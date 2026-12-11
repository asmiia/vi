//! YouTube + SoundCloud with no API keys, done natively in Rust (like Riff, but without a Node server):
//!  - search / radio (recommendations) / charts: direct calls to the sites' own web endpoints over one pooled HTTP client
//!  - SoundCloud streams: resolved natively (client_id scraped from the site, like the website does)
//!  - YouTube streams: `yt-dlp` (it tracks YouTube's constant changes), downloaded and verified automatically on first use
//!  - resolved stream URLs are cached, and the frontend prefetches the next track so playback starts instantly

use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
  collections::HashMap,
  path::{Path, PathBuf},
  process::Command,
  sync::Mutex,
  time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

const STREAM_TTL: Duration = Duration::from_secs(5 * 3600); // googlevideo URLs live ~6h
const BROWSERS: [&str; 7] = ["chrome", "edge", "firefox", "brave", "opera", "vivaldi", "chromium"];
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WebTrack {
  id: String,
  provider: String,
  title: String,
  artist: String,
  album: Option<String>,
  art: Option<String>,
  duration_ms: u64,
  uri: String,
}

/// Unix time until which `yt_direct` is not tried (YouTube is asking this network to sign in).
static DIRECT_OFF_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Serialize, Clone)]
pub struct Stream {
  url: String,
  hls: bool,
}

impl Media {
  /// Forget every resolved stream URL (Settings → Clear cache).
  pub fn clear_streams(&self) {
    self.streams.lock().unwrap().clear();
  }
}

pub struct Media {
  /// yt-dlp runs allowed at the same time (look-aheads queue behind the song you actually clicked).
  fg: tokio::sync::Semaphore,
  /// look-aheads wait in their own lane, so the song you click is never queued behind them
  bg: tokio::sync::Semaphore,
  http: reqwest::Client,
  streams: Mutex<HashMap<String, (Instant, Stream)>>,
  sc_id: tokio::sync::Mutex<Option<String>>,
  visitor: tokio::sync::Mutex<Option<(Instant, String)>>, // YouTube's anonymous visitor id, refreshed every 25 min
  ytdlp: tokio::sync::Mutex<Option<PathBuf>>,
}

fn e2s<E: std::fmt::Display>(e: E) -> String {
  e.to_string()
}

fn s(v: &Value, p: &str) -> Option<String> {
  v.pointer(p).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_owned)
}

/// "4:09" / "1:02:03" -> ms
fn clock_ms(t: &str) -> u64 {
  t.split(':').filter_map(|p| p.parse::<u64>().ok()).fold(0, |a, n| a * 60 + n) * 1000
}

// ---------- artist and album pages (YouTube Music) ----------

/// A tile on an artist page: an album, a single, or a related artist.
#[derive(Serialize, Clone)]
pub struct Card {
  id: String,
  title: String,
  sub: String,
  art: Option<String>,
}

#[derive(Serialize)]
pub struct ArtistPage {
  name: String,
  image: Option<String>,
  songs: Vec<WebTrack>,
  albums: Vec<Card>,
  singles: Vec<Card>,
  videos: Vec<WebTrack>,
  live: Vec<WebTrack>,
  appears: Vec<Card>,
  related: Vec<Card>,
  source: String,
  bio: Option<String>,
  followers: Option<u64>,
}

fn runs_text(v: Option<&Value>) -> String {
  v.and_then(|r| r.pointer("/runs")).and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.get("text").and_then(Value::as_str)).collect::<String>()).unwrap_or_default()
}

/// Last (largest) thumbnail under `.../musicThumbnailRenderer/thumbnail/thumbnails`.
fn thumb_url(v: &Value, base: &str) -> Option<String> {
  v.pointer(&format!("{base}/musicThumbnailRenderer/thumbnail/thumbnails")).and_then(Value::as_array).and_then(|a| a.last()).and_then(|x| s(x, "/url")).map(|u| upsize(&u))
}

/// A song row (artist page, "all songs" list or album page) -> track. `fallback_artist`/`album` fill what the row doesn't say.
fn row_to_track(r: &Value, fallback_artist: &str, album: Option<&str>, fallback_art: Option<&str>) -> Option<WebTrack> {
  let id = s(r, "/playlistItemData/videoId").or_else(|| Regex::new(r#""videoId":"([A-Za-z0-9_-]{11})""#).ok()?.captures(&r.to_string()).map(|c| c[1].to_string()))?;
  let col = |i: usize| runs_text(r.pointer(&format!("/flexColumns/{i}/musicResponsiveListItemFlexColumnRenderer/text")));
  let title = col(0);
  if title.is_empty() {
    return None;
  }
  let artist = Some(col(1)).filter(|x| !x.is_empty()).unwrap_or_else(|| fallback_artist.to_string());
  let dur = runs_text(r.pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text"));
  let alb = Some(col(3)).filter(|x| !x.is_empty()).or_else(|| album.map(str::to_string));
  let mut t = yt_track(&id, title, artist, clock_ms(&dur));
  t.album = alb;
  if let Some(art) = thumb_url(r, "/thumbnail").or_else(|| fallback_art.map(str::to_string)) {
    t.art = Some(art);
  }
  Some(t)
}

fn rows_of(v: &Value) -> Vec<&Value> {
  let mut out = vec![];
  fn walk<'a>(v: &'a Value, out: &mut Vec<&'a Value>) {
    match v {
      Value::Object(m) => {
        if let Some(r) = m.get("musicResponsiveListItemRenderer") {
          out.push(r);
          return;
        }
        m.values().for_each(|x| walk(x, out));
      }
      Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
      _ => {}
    }
  }
  walk(v, &mut out);
  out
}

fn card_of(it: &Value) -> Option<Card> {
  card_from(it.get("musicTwoRowItemRenderer")?)
}

fn card_from(r: &Value) -> Option<Card> {
  let id = s(r, "/navigationEndpoint/browseEndpoint/browseId").or_else(|| s(r, "/navigationEndpoint/watchEndpoint/videoId"))?;
  Some(Card { id, title: runs_text(r.get("title")), sub: runs_text(r.get("subtitle")), art: thumb_url(r, "/thumbnailRenderer") })
}

/// A video tile -> a playable track (its picture is the video's thumbnail).
fn video_of(c: Card) -> WebTrack {
  let artist = c.sub.split(" • ").next().unwrap_or("").to_string();
  let mut t = yt_track(&c.id, c.title, artist, 0);
  t.art = Some(format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", c.id));
  t
}

/// Every tile on a "see all" page (a grid of albums, singles or videos).
fn grid_items(v: &Value) -> Vec<Card> {
  let mut out = vec![];
  fn walk(v: &Value, out: &mut Vec<Card>) {
    match v {
      Value::Object(m) => {
        if let Some(r) = m.get("musicTwoRowItemRenderer") {
          out.extend(card_from(r));
          return;
        }
        m.values().for_each(|x| walk(x, out));
      }
      Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
      _ => {}
    }
  }
  walk(v, &mut out);
  out
}

impl Media {
  async fn ytm_post(&self, endpoint: &str, extra: Value) -> Result<Value, String> {
    let mut body = json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}}});
    for (k, v) in extra.as_object().into_iter().flatten() {
      body[k] = v.clone();
    }
    self.post(&format!("https://music.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false"), body).await
  }

  /// Songs, albums, singles, music videos and related artists of an artist, like YouTube Music's own artist page.
  async fn artist_page(&self, name: &str) -> Result<ArtistPage, String> {
    let (name, pinned) = name.split_once('\u{1}').map_or((name, None), |(n, i)| (n, Some(i))); // name + id: the exact artist that was clicked
    let browse = if let Some(id) = pinned.filter(|i| i.starts_with("UC")) { id.to_string() } else {
    let found = self.ytm_post("search", json!({"query": name, "params": "EgWKAQIgAWoMEA4QChADEAQQCRAF"})).await?;
    let want = norm_text(name);
    rows_of(&found)
      .into_iter()
      .filter_map(|r| {
        let id = s(r, "/navigationEndpoint/browseEndpoint/browseId").filter(|i| i.starts_with("UC"))?;
        Some((id, runs_text(r.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text"))))
      })
      .find(|(_, t)| norm_text(t) == want)
      .map(|(i, _)| i)
      .ok_or("artist not found on YouTube Music")?
    };
    let page = self.ytm_post("browse", json!({"browseId": browse})).await?;
    let sections = page.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = ArtistPage {
      name: runs_text(page.pointer("/header/musicImmersiveHeaderRenderer/title")).chars().collect::<String>(),
      image: thumb_url(&page, "/header/musicImmersiveHeaderRenderer/thumbnail"),
      songs: vec![],
      albums: vec![],
      singles: vec![],
      videos: vec![],
      live: vec![],
      appears: vec![],
      related: vec![],
      source: "youtube".into(),
      bio: None,
      followers: None,
    };
    if out.name.is_empty() {
      out.name = name.to_string();
    }
    let mut more: Option<(String, Option<String>)> = None;
    // "show all" pages of the shelves: (shelf, browse id, params)
    let mut shelf_more: Vec<(&str, String, Option<String>)> = vec![];
    for sec in &sections {
      if let Some(shelf) = sec.get("musicShelfRenderer") {
        // "Top songs": five rows here, the rest behind "Show all"
        out.songs = shelf.get("contents").and_then(Value::as_array).into_iter().flatten().filter_map(|c| c.get("musicResponsiveListItemRenderer")).filter_map(|r| row_to_track(r, &out.name, None, None)).collect();
        if let Some(b) = shelf.pointer("/bottomEndpoint/browseEndpoint") {
          more = s(b, "/browseId").map(|id| (id, s(b, "/params")));
        }
      } else if let Some(car) = sec.get("musicCarouselShelfRenderer") {
        let title = runs_text(car.pointer("/header/musicCarouselShelfBasicHeaderRenderer/title")).to_lowercase();
        let items: Vec<&Value> = car.get("contents").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
        let kind = match title.as_str() {
          "albums" => "albums",
          "singles & eps" => "singles",
          "videos" => "videos",
          "live performances" => "live",
          "featured on" => "appears",
          "fans might also like" => "related",
          _ => "",
        };
        if let Some(b) = car.pointer("/header/musicCarouselShelfBasicHeaderRenderer/moreContentButton/buttonRenderer/navigationEndpoint/browseEndpoint") {
          if let (false, Some(id)) = (kind.is_empty(), s(b, "/browseId")) {
            shelf_more.push((kind, id, s(b, "/params")));
          }
        }
        match kind {
          "albums" => out.albums = items.iter().filter_map(|i| card_of(i)).collect(),
          "singles" => out.singles = items.iter().filter_map(|i| card_of(i)).collect(),
          "videos" => out.videos = items.iter().filter_map(|i| card_of(i)).map(video_of).collect(),
          "live" => out.live = items.iter().filter_map(|i| card_of(i)).map(video_of).collect(),
          "appears" => out.appears = items.iter().filter_map(|i| card_of(i)).collect(),
          "related" => out.related = items.iter().filter_map(|i| card_of(i)).collect(),
          _ => {}
        }
      }
    }
    // "show all" pages: the whole discography, every video, every live performance
    let pages = futures_util::future::join_all(shelf_more.iter().map(|(_, id, params)| {
      let mut extra = json!({"browseId": id});
      if let Some(p) = params {
        extra["params"] = json!(p);
      }
      self.ytm_post("browse", extra)
    }))
    .await;
    for ((kind, _, _), page) in shelf_more.iter().zip(pages) {
      let Ok(page) = page else { continue };
      let all = grid_items(&page);
      match *kind {
        "albums" if all.len() > out.albums.len() => out.albums = all,
        "singles" if all.len() > out.singles.len() => out.singles = all,
        "videos" if all.len() > out.videos.len() => out.videos = all.into_iter().map(video_of).collect(),
        "live" if all.len() > out.live.len() => out.live = all.into_iter().map(video_of).collect(),
        "appears" if all.len() > out.appears.len() => out.appears = all,
        _ => {}
      }
    }
    // the full song list (about 50-100 songs, most popular first, with lengths and albums)
    if let Some((id, params)) = more {
      let mut extra = json!({"browseId": id});
      if let Some(p) = params {
        extra["params"] = json!(p);
      }
      if let Ok(all) = self.ytm_post("browse", extra).await {
        let full: Vec<WebTrack> = rows_of(&all).into_iter().filter_map(|r| row_to_track(r, &out.name, None, None)).take(300).collect();
        if full.len() > out.songs.len() {
          out.songs = full;
        }
      }
    }
    Ok(out)
  }

  /// Full tracks for a list of SoundCloud track ids, in that order (playlists only list bare ids).
  async fn sc_hydrate(&self, ids: &[String]) -> Vec<Value> {
    let parts = futures_util::future::join_all(ids.chunks(50).map(|c| async move { self.sc_json("https://api-v2.soundcloud.com/tracks", &[("ids", c.join(",").as_str())]).await.ok() })).await;
    let by_id: std::collections::HashMap<String, Value> = parts.into_iter().flatten().flat_map(|v| v.as_array().cloned().unwrap_or_default()).filter_map(|t| Some((t.get("id")?.as_i64()?.to_string(), t))).collect();
    ids.iter().filter_map(|i| by_id.get(i).cloned()).collect()
  }

  /// The songs of a SoundCloud playlist or album (a card id like `sc:123`).
  async fn sc_playlist(&self, id: &str) -> Result<Vec<WebTrack>, String> {
    let pl = self.sc_json(&format!("https://api-v2.soundcloud.com/playlists/{id}"), &[]).await?;
    let ids: Vec<String> = pl.get("tracks").and_then(Value::as_array).into_iter().flatten().filter_map(|t| t.get("id").and_then(Value::as_i64)).map(|i| i.to_string()).collect();
    let tracks = parse_sc(&json!({ "collection": self.sc_hydrate(&ids).await }));
    if tracks.is_empty() {
      return Err("no playable songs in that playlist".into());
    }
    Ok(tracks)
  }

  /// A SoundCloud uploader as an artist page: top tracks, all tracks, albums, playlists, related artists, bio.
  async fn sc_artist_page(&self, name: &str) -> Result<ArtistPage, String> {
    let (name, pinned) = name.split_once('\u{1}').map_or((name, None), |(n, i)| (n, Some(i)));
    let user = if let Some(id) = pinned.filter(|i| !i.is_empty() && i.chars().all(|c| c.is_ascii_digit())) { self.sc_json(&format!("https://api-v2.soundcloud.com/users/{id}"), &[]).await? } else {
    let found = self.sc_json("https://api-v2.soundcloud.com/search/users", &[("q", name), ("limit", "6")]).await?;
    let want = norm_text(name);
    found.get("collection").and_then(Value::as_array).into_iter().flatten().find(|u| s(u, "/username").is_some_and(|x| norm_text(&x) == want)).cloned().ok_or("artist not found on SoundCloud")?
    };
    let id = user.get("id").and_then(Value::as_i64).ok_or("no user id")?;
    let base = format!("https://api-v2.soundcloud.com/users/{id}");
    let big = |u: String| u.replace("-large.", "-t500x500.");
    let (top, all, albums, lists, related) = futures_util::future::join5(
      self.sc_json(&format!("{base}/toptracks"), &[("limit", "30")]),
      self.sc_json(&format!("{base}/tracks"), &[("limit", "100")]),
      self.sc_json(&format!("{base}/albums"), &[("limit", "30")]),
      self.sc_json(&format!("{base}/playlists_without_albums"), &[("limit", "30")]),
      self.sc_json(&format!("{base}/relatedartists"), &[("limit", "12")]),
    )
    .await;
    let mut songs = top.map(|v| parse_sc(&v)).unwrap_or_default();
    for t in all.map(|v| parse_sc(&v)).unwrap_or_default() {
      if !songs.iter().any(|x| x.id == t.id) {
        songs.push(t);
      }
    }
    let year = |p: &Value| s(p, "/release_date").or_else(|| s(p, "/created_at")).and_then(|d| d.get(..4).map(str::to_owned)).unwrap_or_default();
    let cards = |v: Result<Value, String>| -> Vec<Card> {
      v.ok().and_then(|v| v.get("collection").and_then(Value::as_array).cloned()).unwrap_or_default().iter().filter_map(|p| {
        let n = p.get("track_count").and_then(Value::as_i64).unwrap_or(0);
        Some(Card {
          id: format!("sc:{}", p.get("id")?.as_i64()?),
          title: s(p, "/title")?,
          sub: format!("{} • {} {}", year(p), n, if n == 1 { "song" } else { "songs" }),
          art: s(p, "/artwork_url").or_else(|| s(p, "/tracks/0/artwork_url")).map(big),
        })
      }).collect()
    };
    let rel: Vec<Card> = related
      .ok()
      .and_then(|v| v.get("collection").and_then(Value::as_array).cloned())
      .unwrap_or_default()
      .iter()
      .filter_map(|u| Some(Card { id: s(u, "/username")?, title: s(u, "/username")?, sub: "Artist".into(), art: s(u, "/avatar_url").filter(|a| !a.contains("default_avatar")).map(big) }))
      .collect();
    Ok(ArtistPage {
      name: s(&user, "/username").unwrap_or_else(|| name.to_string()),
      image: s(&user, "/avatar_url").filter(|a| !a.contains("default_avatar")).map(big),
      songs,
      albums: cards(albums),
      singles: cards(lists),
      videos: vec![],
      live: vec![],
      appears: vec![],
      related: rel,
      source: "soundcloud".into(),
      bio: s(&user, "/description").filter(|d| !d.trim().is_empty()),
      followers: user.get("followers_count").and_then(Value::as_u64),
    })
  }

  /// The songs of one album or single.
  async fn album_page(&self, browse_id: &str) -> Result<Vec<WebTrack>, String> {
    if let Some(id) = browse_id.strip_prefix("sc:") {
      return self.sc_playlist(id).await;
    }
    if browse_id.starts_with("VL") {
      return self.playlist_page(browse_id).await;
    }
    let page = self.ytm_post("browse", json!({"browseId": browse_id})).await?;
    let header = page.pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer");
    let album = header.map(|h| runs_text(h.get("title"))).unwrap_or_default();
    let artist = header.map(|h| runs_text(h.get("straplineTextOne"))).unwrap_or_default();
    let art = header.and_then(|h| thumb_url(h, "/thumbnail"));
    let secondary = page.pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents").cloned().unwrap_or(Value::Null);
    let tracks: Vec<WebTrack> = rows_of(&secondary).into_iter().filter_map(|r| row_to_track(r, &artist, Some(&album), art.as_deref())).collect();
    if tracks.is_empty() {
      return Err("no songs found on that album".into());
    }
    Ok(tracks)
  }
  /// The songs of one playlist (any length, like YouTube Music's own playlist page).
  async fn playlist_page(&self, playlist_id: &str) -> Result<Vec<WebTrack>, String> {
    let browse_id = if playlist_id.starts_with("VL") { playlist_id.to_string() } else { format!("VL{playlist_id}") };
    let page = self.ytm_post("browse", json!({"browseId": browse_id})).await?;
    let header = page.pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer");
    let artist = header.map(|h| runs_text(h.get("straplineTextOne"))).unwrap_or_default();
    let art = header.and_then(|h| thumb_url(h, "/thumbnail"));
    let secondary = page.pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents").cloned().unwrap_or(Value::Null);
    let tracks: Vec<WebTrack> = rows_of(&secondary).into_iter().filter_map(|r| row_to_track(r, &artist, None, art.as_deref())).collect();
    if tracks.is_empty() {
      return Err("no songs found in that playlist (it may be private or not on YouTube Music)".into());
    }
    Ok(tracks)
  }
}

/// Profile pictures for a list of artist names (YouTube Music's artist search, first exact match). Names it can't find are left out.
#[tauri::command]
pub async fn yt_artist_images(media: State<'_, Media>, names: Vec<String>) -> Result<std::collections::HashMap<String, String>, String> {
  let mut found: Vec<Result<Value, String>> = vec![];
  for chunk in names.iter().take(40).collect::<Vec<_>>().chunks(6) { // 6 requests at a time, not all at once
    found.extend(futures_util::future::join_all(chunk.iter().map(|n| media.ytm_post("search", json!({"query": n, "params": "EgWKAQIgAWoMEA4QChADEAQQCRAF"})))).await);
  }
  let mut out = std::collections::HashMap::new();
  for (name, res) in names.iter().zip(found) {
    let Ok(res) = res else { continue };
    let want = norm_text(name);
    let hit = rows_of(&res).into_iter().find(|r| norm_text(&runs_text(r.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text"))) == want);
    if let Some(u) = hit.and_then(|r| thumb_url(r, "/thumbnail")) {
      out.insert(name.clone(), u);
    }
  }
  // not on YouTube Music (a SoundCloud uploader, say): use their SoundCloud profile picture
  let missing: Vec<&String> = names.iter().take(40).filter(|n| !out.contains_key(*n)).collect();
  let m: &Media = &media;
  let mut users: Vec<Result<Value, String>> = vec![];
  for chunk in missing.chunks(6) {
    users.extend(futures_util::future::join_all(chunk.iter().map(|n| async move { m.sc_json("https://api-v2.soundcloud.com/search/users", &[("q", n.as_str()), ("limit", "6")]).await })).await);
  }
  for (name, res) in missing.iter().zip(users) {
    let Ok(res) = res else { continue };
    let want = norm_text(name);
    let avatar = res.get("collection").and_then(Value::as_array).into_iter().flatten().find(|u| s(u, "/username").is_some_and(|x| norm_text(&x) == want)).and_then(|u| s(u, "/avatar_url")).filter(|u| !u.contains("default_avatar"));
    if let Some(a) = avatar {
      out.insert((*name).clone(), a.replace("-large.", "-t500x500."));
    }
  }
  Ok(out)
}

/// The first "load more" token anywhere in a YouTube Music response.
fn find_continuation(v: &Value) -> Option<String> {
  match v {
    Value::Object(m) => m.get("nextContinuationData").and_then(|n| n.get("continuation")).and_then(Value::as_str).map(str::to_owned).or_else(|| m.values().find_map(find_continuation)),
    Value::Array(a) => a.iter().find_map(find_continuation),
    _ => None,
  }
}

#[derive(Serialize)]
pub struct LinkResult {
  kind: &'static str, // "track" | "list" | "artist"
  title: String,
  name: Option<String>,
  tracks: Vec<WebTrack>,
}

/// What a pasted link points at (a SoundCloud or YouTube song, playlist or profile).
async fn resolve_link_of(m: &Media, url: &str) -> Result<LinkResult, String> {
  let u = reqwest::Url::parse(url.trim()).map_err(|_| "that is not a link")?;
  let host = u.host_str().unwrap_or("").to_lowercase();
  if host == "soundcloud.com" || host.ends_with(".soundcloud.com") {
    let v = m.sc_json("https://api-v2.soundcloud.com/resolve", &[("url", url.trim())]).await?;
    return match s(&v, "/kind").as_deref() {
      Some("track") => Ok(LinkResult { kind: "track", title: s(&v, "/title").unwrap_or_default(), name: None, tracks: parse_sc(&json!({ "collection": [v] })) }),
      Some("playlist") => {
        let ids: Vec<String> = v.get("tracks").and_then(Value::as_array).into_iter().flatten().filter_map(|t| t.get("id").and_then(Value::as_i64)).map(|i| i.to_string()).collect();
        let tracks = parse_sc(&json!({ "collection": m.sc_hydrate(&ids).await }));
        Ok(LinkResult { kind: "list", title: s(&v, "/title").unwrap_or_else(|| "Playlist".into()), name: None, tracks })
      }
      Some("user") => Ok(LinkResult { kind: "artist", title: String::new(), name: s(&v, "/username"), tracks: vec![] }),
      _ => Err("that SoundCloud link is not a song, playlist or profile".into()),
    };
  }
  if host == "youtu.be" || host.ends_with("youtube.com") {
    let q: std::collections::HashMap<String, String> = u.query_pairs().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let vid = q.get("v").cloned().or_else(|| if host == "youtu.be" { u.path_segments().and_then(|mut p| p.next()).map(str::to_owned) } else { u.path_segments().and_then(|mut p| (p.next() == Some("shorts")).then(|| p.next().map(str::to_owned)).flatten()) });
    let plist = q.get("list").filter(|l| l.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
    if vid.is_none() {
      if let Some(l) = plist {
        let tracks = m.playlist_page(l).await?;
        return Ok(LinkResult { kind: "list", title: "Playlist".into(), name: None, tracks });
      }
    }
    let vid = vid.filter(|v| v.len() == 11 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')).ok_or("that YouTube link is not a video or playlist")?;
    let o: Value = m.http.get("https://www.youtube.com/oembed").query(&[("url", format!("https://www.youtube.com/watch?v={vid}")), ("format", "json".to_string())]).send().await.map_err(e2s)?.json().await.map_err(e2s)?;
    let mut t = yt_track(&vid, s(&o, "/title").unwrap_or_default(), s(&o, "/author_name").unwrap_or_default().trim_end_matches(" - Topic").to_string(), 0);
    t.art = Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"));
    return Ok(LinkResult { kind: "track", title: t.title.clone(), name: None, tracks: vec![t] });
  }
  Err("that link is not supported (SoundCloud and YouTube links work)".into())
}

#[tauri::command]
pub async fn resolve_link(media: State<'_, Media>, url: String) -> Result<LinkResult, String> {
  resolve_link_of(&media, &url).await
}

#[derive(Serialize, Default)]
pub struct SearchAll {
  artists: Vec<Card>,
  albums: Vec<Card>,
  playlists: Vec<Card>,
  videos: Vec<WebTrack>,
  profiles: Vec<Card>,
}

/// Tiles from a YouTube Music search page (`prefix` picks artists "UC", albums "MPRE", playlists "VL").
fn list_cards(v: &Value, prefix: &str) -> Vec<Card> {
  rows_of(v)
    .into_iter()
    .filter_map(|r| {
      let id = s(r, "/navigationEndpoint/browseEndpoint/browseId").filter(|i| i.starts_with(prefix))?;
      let title = runs_text(r.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text"));
      let sub = runs_text(r.pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text"));
      (!title.is_empty()).then(|| Card { id, title, sub, art: thumb_url(r, "/thumbnail") })
    })
    .collect()
}

/// One short piece of text from a chat model API (OpenAI-compatible: OpenAI, Groq, OpenRouter, Ollama, LM Studio; or Anthropic).
/// The key is sent only to the address you typed; plain http is accepted only for this computer (Ollama, LM Studio).
#[tauri::command]
pub async fn dj_line(media: State<'_, Media>, kind: String, url: String, key: String, model: String, system: String, user: String) -> Result<String, String> {
  dj_line_of(&media, kind, url, key, model, system, user).await
}

async fn dj_line_of(media: &Media, kind: String, url: String, key: String, model: String, system: String, user: String) -> Result<String, String> {
  let u = reqwest::Url::parse(url.trim()).map_err(|_| "that API address is not a valid URL")?;
  let local = matches!(u.host_str(), Some("localhost") | Some("127.0.0.1") | Some("[::1]") | Some("::1"));
  if !(u.scheme() == "https" || (u.scheme() == "http" && local)) {
    return Err("the API address must start with https:// (http:// only works for localhost)".into());
  }
  if model.trim().is_empty() || model.len() > 120 || system.len() > 4000 || user.len() > 4000 {
    return Err("missing model name".into());
  }
  let base = url.trim().trim_end_matches('/');
  let timeout = std::time::Duration::from_secs(12);
  let (text, status) = if kind == "anthropic" {
    let r = media.http.post(format!("{base}/v1/messages")).timeout(timeout).header("x-api-key", key.trim()).header("anthropic-version", "2023-06-01")
      .json(&json!({"model": model, "max_tokens": 120, "system": system, "messages": [{"role": "user", "content": user}]})).send().await.map_err(e2s)?;
    let st = r.status();
    (r.json::<Value>().await.map_err(e2s)?, st)
  } else {
    let mut rq = media.http.post(format!("{base}/chat/completions")).timeout(timeout)
      .json(&json!({"model": model, "max_tokens": 120, "temperature": 0.9, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}));
    if !key.trim().is_empty() {
      rq = rq.bearer_auth(key.trim());
    }
    let r = rq.send().await.map_err(e2s)?;
    let st = r.status();
    (r.json::<Value>().await.map_err(e2s)?, st)
  };
  if !status.is_success() {
    return Err(format!("the API said {} ({})", status.as_u16(), s(&text, "/error/message").unwrap_or_default()));
  }
  let out = s(&text, "/content/0/text").or_else(|| s(&text, "/choices/0/message/content")).unwrap_or_default();
  let out = out.trim().trim_matches('"').trim().to_string();
  if out.is_empty() { Err("the API returned no text".into()) } else { Ok(out.chars().take(400).collect()) }
}

#[derive(Serialize)]
pub struct Saved {
  path: String,
  title: String,
  artist: String,
  album: Option<String>,
  art: Option<String>,
  duration_ms: u64,
}

/// Where downloads go: the folder you chose, or the Music folder / Vi.
fn downloads_folder(app: &AppHandle, dir: Option<String>) -> Result<PathBuf, String> {
  let d = match dir.filter(|d| !d.trim().is_empty()) {
    Some(d) => PathBuf::from(d),
    None => app.path().audio_dir().or_else(|_| app.path().app_data_dir()).map_err(e2s)?.join("Vi"),
  };
  if !d.is_absolute() || d.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
    return Err("choose a full folder path".into());
  }
  Ok(d)
}

/// Native folder picker for the downloads folder (None when cancelled).
#[tauri::command]
pub async fn choose_folder(app: AppHandle) -> Result<Option<String>, String> {
  use tauri_plugin_dialog::DialogExt;
  let a = app.clone();
  let picked = tauri::async_runtime::spawn_blocking(move || a.dialog().file().blocking_pick_folder()).await.map_err(e2s)?;
  Ok(picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
}

/// Shows a folder or a file's folder in the file manager.
#[tauri::command]
pub fn show_in_folder(app: AppHandle, path: String) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  let p = PathBuf::from(&path);
  if !p.exists() || !p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
    return Err("that folder does not exist".into());
  }
  if p.is_dir() { app.opener().open_path(path, None::<&str>).map_err(e2s) } else { app.opener().reveal_item_in_dir(p).map_err(e2s) }
}

#[tauri::command]
pub fn downloads_dir(app: AppHandle, dir: Option<String>) -> Result<String, String> {
  Ok(downloads_folder(&app, dir)?.to_string_lossy().into_owned())
}

const CHUNK: u64 = 4 << 20;
const MAX_DOWNLOAD: u64 = 400 << 20;

/// A plain audio file, fetched in pieces (a single long request to YouTube's servers is slowed down). Returns the file extension.
async fn download_plain(http: &reqwest::Client, url: &str, dest: &Path, emit: &(dyn Fn(u32) + Send + Sync)) -> Result<&'static str, String> {
  use futures_util::StreamExt;
  use tokio::io::AsyncWriteExt;
  let ua = crate::proxy::gv_ua(url);
  let mut f = tokio::fs::File::create(dest).await.map_err(e2s)?;
  let (mut pos, mut total, mut ext) = (0u64, None::<u64>, None);
  loop {
    let r = http.get(url).header("User-Agent", ua).header("Range", format!("bytes={pos}-{}", pos + CHUNK - 1)).timeout(std::time::Duration::from_secs(90)).send().await.map_err(e2s)?;
    let code = r.status().as_u16();
    if code != 206 && code != 200 {
      return Err(format!("the download failed ({code})"));
    }
    if ext.is_none() {
      ext = crate::dl::ext_for(r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or(""), url);
    }
    if code == 200 {
      // the server ignored the range: it sends everything at once
      let mut got = 0u64;
      let mut body = r.bytes_stream();
      while let Some(c) = body.next().await {
        let c = c.map_err(e2s)?;
        got += c.len() as u64;
        if got > MAX_DOWNLOAD {
          return Err("that file is too large".into());
        }
        f.write_all(&c).await.map_err(e2s)?;
      }
      break;
    }
    total = total.or_else(|| r.headers().get("content-range").and_then(|v| v.to_str().ok()).and_then(|v| v.rsplit('/').next()).and_then(|t| t.parse().ok()));
    let bytes = r.bytes().await.map_err(e2s)?;
    f.write_all(&bytes).await.map_err(e2s)?;
    pos += bytes.len() as u64;
    if let Some(t) = total {
      emit((pos * 100 / t.max(1)).min(99) as u32);
    }
    if bytes.is_empty() || total.is_none_or(|t| pos >= t) || pos > MAX_DOWNLOAD {
      break;
    }
  }
  f.flush().await.map_err(e2s)?;
  ext.ok_or_else(|| "that stream is not an audio file Vi can keep".to_string())
}

/// A streaming playlist (SoundCloud). Fragmented AAC is turned into a plain .aac stream (every frame gets its small header), which
/// every player and Vi's own player read; an MP3 stream is joined as it is. Returns the file extension.
async fn download_hls(http: &reqwest::Client, url: &str, dest: &Path, emit: &(dyn Fn(u32) + Send + Sync)) -> Result<&'static str, String> {
  use tokio::io::AsyncWriteExt;
  let get_text = |u: String| {
    let h = http.clone();
    async move { h.get(&u).timeout(std::time::Duration::from_secs(30)).send().await.map_err(e2s)?.text().await.map_err(e2s) }
  };
  let mut playlist_url = url.to_string();
  let (mut init, mut segs, variant) = crate::dl::parse_hls(&get_text(playlist_url.clone()).await?, &playlist_url);
  if let Some(v) = variant {
    playlist_url = v;
    let t = crate::dl::parse_hls(&get_text(playlist_url.clone()).await?, &playlist_url);
    init = t.0;
    segs = t.1;
  }
  if segs.is_empty() {
    return Err("the stream has nothing to download".into());
  }
  let cfg = match init {
    Some(u) => {
      let bytes = http.get(&u).timeout(std::time::Duration::from_secs(30)).send().await.map_err(e2s)?.bytes().await.map_err(e2s)?;
      Some(crate::dl::aac_config(&bytes).ok_or("this stream's audio format is not one Vi can save")?)
    }
    None => None,
  };
  let mut f = tokio::fs::File::create(dest).await.map_err(e2s)?;
  let n = segs.len();
  let mut done = 0usize;
  let mut ext = if cfg.is_some() { Some("aac") } else { None };
  for batch in segs.chunks(4) {
    let parts = futures_util::future::join_all(batch.iter().map(|u| async move { http.get(u).timeout(std::time::Duration::from_secs(30)).send().await.map_err(e2s)?.bytes().await.map_err(e2s) })).await;
    for p in parts {
      let p = p?;
      match cfg {
        Some(c) => {
          let mut out = Vec::with_capacity(p.len() + p.len() / 20);
          crate::dl::segment_to_adts(&p, c, &mut out);
          f.write_all(&out).await.map_err(e2s)?;
        }
        None => {
          if ext.is_none() {
            ext = if p.starts_with(b"ID3") || (p.len() > 1 && p[0] == 0xFF && p[1] & 0xE0 == 0xE0) { Some("mp3") } else { None };
            if ext.is_none() {
              return Err("this stream's audio format is not one Vi can save".into());
            }
          }
          f.write_all(&p).await.map_err(e2s)?;
        }
      }
    }
    done += batch.len();
    emit((done * 100 / n).min(99) as u32);
  }
  f.flush().await.map_err(e2s)?;
  ext.ok_or_else(|| "nothing was downloaded".to_string())
}

/// Saves a YouTube or SoundCloud song as a real file (m4a / mp3) with title, artist, album and cover art written into it.
#[tauri::command]
pub async fn download_track(app: AppHandle, media: State<'_, Media>, uri: String, title: String, artist: String, album: Option<String>, art: Option<String>, dir: Option<String>, bin: Option<String>, cookies: Option<String>) -> Result<Saved, String> {
  let out_dir = downloads_folder(&app, dir)?;
  tokio::fs::create_dir_all(&out_dir).await.map_err(e2s)?;
  let (a2, u2) = (app.clone(), uri.clone());
  let emit = move |pct: u32| {
    let _ = a2.emit("dl-progress", json!({ "uri": u2, "pct": pct }));
  };
  let st = if uri.starts_with("sc|") {
    media.sc_resolve(&uri).await?
  } else if uri.starts_with("https://") {
    let exe = media.ensure_ytdlp(&app, &bin).await?;
    // m4a (AAC) so it can carry tags and plays everywhere
    media.resolve_yt(exe, uri.clone(), cookies.clone(), "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best".to_string(), &[Some("web_creator"), None, Some("android_vr")], true).await?
  } else {
    return Err("only YouTube and SoundCloud songs can be downloaded".into());
  };
  let tmp = out_dir.join(format!(".vi-download-{}.part", rand::random::<u32>()));
  let ext = if st.hls {
    download_hls(&media.http, &st.url, &tmp, &emit).await.inspect_err(|_| {
      let _ = std::fs::remove_file(&tmp);
    })?
  } else {
    download_plain(&media.http, &st.url, &tmp, &emit).await.inspect_err(|_| {
      let _ = std::fs::remove_file(&tmp);
    })?
  };
  let path = crate::dl::free_path(&out_dir, &crate::dl::safe_name(&artist, &title), ext);
  tokio::fs::rename(&tmp, &path).await.map_err(e2s)?;
  // the cover picture, only from the picture servers Vi already trusts
  let cover = match art.as_deref().and_then(|a| reqwest::Url::parse(a).ok()).filter(|u| u.scheme() == "https" && u.host_str().is_some_and(crate::proxy::image_host)) {
    Some(u) => match media.http.get(u).timeout(std::time::Duration::from_secs(20)).send().await {
      Ok(r) if r.status().is_success() => r.bytes().await.ok().filter(|b| b.len() < 8 << 20).map(|b| b.to_vec()),
      _ => None,
    },
    None => None,
  };
  let (p2, t2, ar2, al2) = (path.clone(), title.clone(), artist.clone(), album.clone());
  let ms = tauri::async_runtime::spawn_blocking(move || crate::dl::tag_file(&p2, &t2, &ar2, al2.as_deref(), cover)).await.map_err(e2s)?;
  emit(100);
  Ok(Saved { path: path.to_string_lossy().into_owned(), title, artist, album, art, duration_ms: ms.unwrap_or(0) })
}

/// Translates lyric lines (the free web translation endpoint, no key). Returns one translation per input line, in order.
#[tauri::command]
pub async fn translate_lines(media: State<'_, Media>, texts: Vec<String>, to: String) -> Result<Vec<String>, String> {
  translate_lines_of(&media, texts, to).await
}

async fn translate_lines_of(media: &Media, texts: Vec<String>, to: String) -> Result<Vec<String>, String> {
  if texts.len() > 400 || !to.chars().all(|c| c.is_ascii_alphabetic() || c == '-') || to.is_empty() || to.len() > 8 {
    return Err("bad request".into());
  }
  let idx: Vec<usize> = texts.iter().enumerate().filter(|(_, t)| !t.trim().is_empty()).map(|(i, _)| i).collect();
  let body: String = idx.iter().map(|i| texts[*i].replace('\n', " ")).collect::<Vec<_>>().join("\n");
  if body.is_empty() || body.len() > 20000 {
    return Ok(vec![String::new(); texts.len()]);
  }
  let r = media.http.post("https://translate.googleapis.com/translate_a/single").timeout(std::time::Duration::from_secs(15))
    .query(&[("client", "gtx"), ("sl", "auto"), ("tl", to.as_str()), ("dt", "t")]).form(&[("q", body.as_str())]).send().await.map_err(e2s)?;
  if !r.status().is_success() {
    return Err(format!("the translation service said {}", r.status().as_u16()));
  }
  let v: Value = r.json().await.map_err(e2s)?;
  let joined: String = v.get(0).and_then(Value::as_array).into_iter().flatten().filter_map(|seg| seg.get(0).and_then(Value::as_str)).collect();
  let parts: Vec<&str> = joined.split('\n').collect();
  let mut out = vec![String::new(); texts.len()];
  if parts.len() >= idx.len() {
    for (k, i) in idx.iter().enumerate() {
      out[*i] = parts[k].trim().to_string();
    }
  } else {
    return Err("the translation came back in a different shape".into());
  }
  Ok(out)
}

/// Speech from a text-to-speech API (OpenAI-compatible `/audio/speech`): returns the MP3 as base64. Same address rules as `dj_line`.
#[tauri::command]
pub async fn dj_speech(media: State<'_, Media>, kind: Option<String>, url: String, key: String, model: String, voice: String, text: String) -> Result<String, String> {
  dj_speech_of(&media, kind.unwrap_or_default(), url, key, model, voice, text).await
}

async fn dj_speech_of(media: &Media, kind: String, url: String, key: String, model: String, voice: String, text: String) -> Result<String, String> {
  use base64::Engine;
  if kind == "elevenlabs" {
    // ElevenLabs: its own address (fixed) and request shape; the voice is an id made of letters and digits
    let text: String = text.chars().filter(|c| !c.is_control() || *c == ' ').take(500).collect();
    if key.trim().is_empty() || text.trim().is_empty() || voice.is_empty() || voice.len() > 40 || !voice.chars().all(|c| c.is_ascii_alphanumeric()) || model.len() > 60 {
      return Err("missing key, voice or text".into());
    }
    let r = media.http.post(format!("https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_64")).timeout(std::time::Duration::from_secs(25))
      .header("xi-api-key", key.trim()).json(&json!({"text": text, "model_id": if model.trim().is_empty() { "eleven_turbo_v2_5" } else { model.trim() }})).send().await.map_err(e2s)?;
    let st = r.status();
    if !st.is_success() {
      let body: Value = r.json().await.unwrap_or(Value::Null);
      return Err(format!("ElevenLabs said {} ({})", st.as_u16(), s(&body, "/detail/message").or_else(|| s(&body, "/detail")).unwrap_or_default()));
    }
    let bytes = r.bytes().await.map_err(e2s)?;
    return if bytes.is_empty() || bytes.len() > 4 << 20 { Err("ElevenLabs returned no usable audio".into()) } else { Ok(base64::engine::general_purpose::STANDARD.encode(bytes)) };
  }
  let u = reqwest::Url::parse(url.trim()).map_err(|_| "that API address is not a valid URL")?;
  let local = matches!(u.host_str(), Some("localhost") | Some("127.0.0.1") | Some("[::1]") | Some("::1"));
  if !(u.scheme() == "https" || (u.scheme() == "http" && local)) {
    return Err("the API address must start with https:// (http:// only works for localhost)".into());
  }
  let text: String = text.chars().filter(|c| !c.is_control() || *c == ' ').take(500).collect();
  if model.trim().is_empty() || voice.trim().is_empty() || model.len() > 120 || voice.len() > 120 || text.trim().is_empty() {
    return Err("missing model, voice or text".into());
  }
  let base = url.trim().trim_end_matches('/');
  let mut rq = media.http.post(format!("{base}/audio/speech")).timeout(std::time::Duration::from_secs(25)).json(&json!({"model": model, "voice": voice, "input": text, "response_format": "mp3"}));
  if !key.trim().is_empty() {
    rq = rq.bearer_auth(key.trim());
  }
  let r = rq.send().await.map_err(e2s)?;
  let st = r.status();
  if !st.is_success() {
    let body: Value = r.json().await.unwrap_or(Value::Null);
    return Err(format!("the voice API said {} ({})", st.as_u16(), s(&body, "/error/message").unwrap_or_default()));
  }
  let bytes = r.bytes().await.map_err(e2s)?;
  if bytes.is_empty() || bytes.len() > 4 << 20 {
    return Err("the voice API returned no usable audio".into());
  }
  Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Video rows of a YouTube Music search: "Channel • 16M views • 2:47" is split up (artist, views, length) instead of ending up in the artist name.
fn video_rows(v: &Value) -> Vec<WebTrack> {
  rows_of(v)
    .into_iter()
    .filter_map(|r| {
      let id = s(r, "/playlistItemData/videoId")?;
      let title = runs_text(r.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text"));
      let sub = runs_text(r.pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text"));
      let segs: Vec<&str> = sub.split(" • ").map(str::trim).collect();
      let dur = segs.last().filter(|x| segs.len() > 1 && x.contains(':')).map(|x| clock_ms(x)).unwrap_or(0);
      let mut t = yt_track(&id, title, segs.first().copied().unwrap_or("").to_string(), dur);
      t.album = segs.iter().find(|x| x.ends_with("views") || x.ends_with("view")).map(|x| x.to_string());
      t.art = Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg"));
      Some(t)
    })
    .collect()
}

/// Everything besides plain songs for a search: artists, albums, playlists, videos (YouTube Music) and SoundCloud people / playlists.
#[tauri::command]
pub async fn search_all(media: State<'_, Media>, query: String) -> Result<SearchAll, String> {
  search_all_of(&media, query).await
}

async fn search_all_of(m: &Media, query: String) -> Result<SearchAll, String> {
  let ytm = |params: &'static str| { let q = query.clone(); async move { m.ytm_post("search", json!({"query": q, "params": params})).await.ok() } };
  let ((artists, albums, playlists, videos, users), sc_lists) = futures_util::future::join(
    futures_util::future::join5(
      ytm("EgWKAQIgAWoMEA4QChADEAQQCRAF"),
      ytm("EgWKAQIYAWoMEA4QChADEAQQCRAF"),
      ytm("EgWKAQIoAWoMEA4QChADEAQQCRAF"),
      ytm("EgWKAQIQAWoMEA4QChADEAQQCRAF"),
      async { m.sc_json("https://api-v2.soundcloud.com/search/users", &[("q", query.as_str()), ("limit", "12")]).await.ok() },
    ),
    async { m.sc_json("https://api-v2.soundcloud.com/search/playlists_without_albums", &[("q", query.as_str()), ("limit", "12")]).await.ok() },
  )
  .await;
  let big = |u: String| u.replace("-large.", "-t500x500.");
  let mut out = SearchAll::default();
  out.artists = artists.map(|v| list_cards(&v, "UC")).unwrap_or_default();
  out.albums = albums.map(|v| list_cards(&v, "MPRE")).unwrap_or_default();
  out.playlists = playlists.map(|v| list_cards(&v, "VL")).unwrap_or_default();
  out.videos = videos.map(|v| video_rows(&v)).unwrap_or_default();
  out.profiles = users
    .and_then(|v| v.get("collection").and_then(Value::as_array).cloned())
    .unwrap_or_default()
    .iter()
    .filter_map(|u| Some(Card { id: u.get("id")?.as_u64()?.to_string(), title: s(u, "/username")?, sub: format!("{} followers", u.get("followers_count").and_then(Value::as_u64).unwrap_or(0)), art: s(u, "/avatar_url").filter(|a| !a.contains("default_avatar")).map(big) }))
    .collect();
  out.playlists.extend(
    sc_lists
      .and_then(|v| v.get("collection").and_then(Value::as_array).cloned())
      .unwrap_or_default()
      .iter()
      .filter_map(|p| {
        let n = p.get("track_count").and_then(Value::as_i64).unwrap_or(0);
        Some(Card { id: format!("sc:{}", p.get("id")?.as_i64()?), title: s(p, "/title")?, sub: format!("{n} songs • {} • SoundCloud", s(p, "/user/username").unwrap_or_default()), art: s(p, "/artwork_url").map(big) })
      }),
  );
  Ok(out)
}

/// A SoundCloud uploader's profile banner (their "visual"), if they set one.
#[tauri::command]
pub async fn sc_user_banner(media: State<'_, Media>, name: String) -> Result<Option<String>, String> {
  let res = media.sc_json("https://api-v2.soundcloud.com/search/users", &[("q", name.as_str()), ("limit", "6")]).await?;
  let want = norm_text(&name);
  Ok(res.get("collection").and_then(Value::as_array).into_iter().flatten().find(|u| s(u, "/username").is_some_and(|x| norm_text(&x) == want)).and_then(|u| s(u, "/visuals/visuals/0/visual_url")))
}

/// Open an album by name: YouTube Music's album search, then the album page (so a saved album opens like a real one, not a search).
#[tauri::command]
pub async fn yt_open_album(media: State<'_, Media>, title: String, artist: String) -> Result<Vec<WebTrack>, String> {
  let found = media.ytm_post("search", json!({"query": format!("{title} {artist}"), "params": "EgWKAQIYAWoMEA4QChADEAQQCRAF"})).await?;
  let want = norm_text(&title);
  let all: Vec<(String, String)> = rows_of(&found)
    .into_iter()
    .filter_map(|r| {
      let id = s(r, "/navigationEndpoint/browseEndpoint/browseId").filter(|i| i.starts_with("MPRE"))?;
      Some((id, runs_text(r.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text"))))
    })
    .collect();
  let id = all.iter().find(|(_, t)| norm_text(t) == want).or(all.first()).map(|(i, _)| i.clone()).ok_or("album not found on YouTube Music")?;
  media.album_page(&id).await
}

#[tauri::command]
pub async fn sc_artist(media: State<'_, Media>, name: String) -> Result<ArtistPage, String> {
  media.sc_artist_page(&name).await
}

#[tauri::command]
pub async fn yt_artist(media: State<'_, Media>, name: String) -> Result<ArtistPage, String> {
  media.artist_page(&name).await
}

#[tauri::command]
pub async fn yt_album(media: State<'_, Media>, browse_id: String) -> Result<Vec<WebTrack>, String> {
  if !browse_id.starts_with("MPRE") && !browse_id.starts_with("VL") && !(browse_id.starts_with("sc:") && browse_id[3..].chars().all(|c| c.is_ascii_digit())) {
    return Err("not an album".into());
  }
  media.album_page(&browse_id).await
}

/// One row of YouTube Music's "Videos" search.
#[derive(Debug, Clone)]
struct VideoHit {
  id: String,
  title: String,
  artist: String,
  duration_ms: u64,
  /// MUSIC_VIDEO_TYPE_OMV = the official music video; UGC = somebody's upload; ATV = the audio-only "art track"
  kind: String,
}

fn parse_ytm_videos(v: &Value) -> Vec<VideoHit> {
  fn walk(v: &Value, out: &mut Vec<VideoHit>, re_kind: &Regex, re_id: &Regex) {
    match v {
      Value::Object(m) => {
        if let Some(r) = m.get("musicResponsiveListItemRenderer") {
          let col = |i: usize| -> String {
            r.pointer(&format!("/flexColumns/{i}/musicResponsiveListItemFlexColumnRenderer/text/runs"))
              .and_then(Value::as_array)
              .map(|runs| runs.iter().filter_map(|x| x.get("text").and_then(Value::as_str)).collect::<String>())
              .unwrap_or_default()
          };
          let raw = r.to_string();
          let sub = col(1); // "Foster The People • 1.2B views • 4:16"
          let parts: Vec<&str> = sub.split(" • ").collect();
          if let (Some(id), Some(kind)) = (re_id.captures(&raw).map(|c| c[1].to_string()), re_kind.find(&raw)) {
            out.push(VideoHit {
              id,
              title: col(0),
              artist: parts.first().copied().unwrap_or("").to_string(),
              duration_ms: parts.last().map(|d| clock_ms(d)).unwrap_or(0),
              kind: kind.as_str().to_string(),
            });
          }
          return;
        }
        for x in m.values() {
          walk(x, out, re_kind, re_id);
        }
      }
      Value::Array(items) => {
        for x in items {
          walk(x, out, re_kind, re_id);
        }
      }
      _ => {}
    }
  }
  let (re_kind, re_id) = (Regex::new(r"MUSIC_VIDEO_TYPE_[A-Z_]+").unwrap(), Regex::new(r#""videoId":"([A-Za-z0-9_-]{11})""#).unwrap());
  let mut out = vec![];
  walk(v, &mut out, &re_kind, &re_id);
  out
}

fn norm_text(s: &str) -> String {
  let mut out = String::new();
  let mut skip = 0;
  for c in s.to_lowercase().chars() {
    match c {
      '(' | '[' => skip += 1,
      ')' | ']' => skip = (skip as i32 - 1).max(0) as usize,
      c if skip == 0 && (c.is_alphanumeric() || c.is_whitespace()) => out.push(c),
      _ => {}
    }
  }
  out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The OFFICIAL music video for a song, or None. Needs: YouTube's own "official music video" flag (or an "official video" title),
/// the same song title and artist, and none of the usual look-alikes (live, remix, karaoke, lyric / audio uploads, covers...).
fn pick_music_video(song: &str, artist: &str, duration_ms: u64, hits: &[VideoHit]) -> Option<String> {
  const BAD: [&str; 18] = ["remix", "live", "karaoke", "cover", "instrumental", "acoustic", "slowed", "sped up", "nightcore", "8d", "reverb", "lyric", "audio", "visualizer", "reaction", "tutorial", "bass boosted", "vocals only"];
  let (song_n, artist_n) = (norm_text(song), norm_text(artist));
  hits
    .iter()
    .find(|h| {
      let (t, ar) = (norm_text(&h.title), norm_text(&h.artist));
      let official = h.kind.ends_with("_OMV") || (h.title.to_lowercase().contains("official") && h.title.to_lowercase().contains("video"));
      let looks_alike = BAD.iter().any(|w| h.title.to_lowercase().contains(w) && !song.to_lowercase().contains(w));
      official
        && !h.kind.ends_with("_ATV")
        && !looks_alike
        && !song_n.is_empty()
        && t.contains(&song_n)
        && (artist_n.is_empty() || ar.contains(&artist_n) || t.contains(&artist_n) || artist_n.contains(&ar))
        && (duration_ms == 0 || h.duration_ms == 0 || h.duration_ms.abs_diff(duration_ms) <= 40_000)
    })
    .map(|h| h.id.clone())
}

fn yt_track(id: &str, title: String, artist: String, duration_ms: u64) -> WebTrack {
  WebTrack {
    id: id.into(),
    provider: "youtube".into(),
    title,
    artist: artist.trim_end_matches(" - Topic").to_string(),
    album: None,
    art: Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg")),
    duration_ms,
    uri: format!("https://www.youtube.com/watch?v={id}"),
  }
}

/// googleusercontent art comes in tiny sizes (=w120-h120...); ask for a sharper one.
fn upsize(u: &str) -> String {
  match u.rfind("=w") {
    Some(i) if u.contains("googleusercontent") => format!("{}=w400-h400-l90-rj", &u[..i]),
    _ => u.to_string(),
  }
}

/// YouTube Music "songs" search: real songs with square album art, artist and album.
fn parse_ytm_search(v: &Value) -> Vec<WebTrack> {
  // the first page lists songs in shelves; a "load more" page lists them in one continuation shelf
  let first = v.pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents").and_then(Value::as_array).into_iter().flatten().filter_map(|sec| sec.pointer("/musicShelfRenderer/contents").and_then(Value::as_array)).flatten();
  let more = v.pointer("/continuationContents/musicShelfContinuation/contents").and_then(Value::as_array).into_iter().flatten();
  first
    .chain(more)
    .filter_map(|c| c.get("musicResponsiveListItemRenderer"))
    .filter_map(|r| {
      let id = s(r, "/playlistItemData/videoId")?;
      let title = s(r, "/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")?;
      let runs = r.pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")?.as_array()?;
      // "Artist • Album • 2:39": split the runs on the bullet separators
      let mut segs = vec![String::new()];
      for run in runs {
        match run.get("text").and_then(Value::as_str).unwrap_or("") {
          " • " => segs.push(String::new()),
          t => segs.last_mut().unwrap().push_str(t),
        }
      }
      let dur = segs.last().filter(|x| segs.len() > 1 && x.contains(':')).map(|x| clock_ms(x)).unwrap_or(0);
      let mut t = yt_track(&id, title, segs[0].clone(), dur);
      t.album = (segs.len() >= 3).then(|| segs[1].clone());
      if let Some(a) = r.pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails").and_then(Value::as_array).and_then(|a| a.last()).and_then(|x| s(x, "/url")) {
        t.art = Some(upsize(&a));
      }
      Some(t)
    })
    .collect()
}

fn parse_yt_search(v: &Value) -> Vec<WebTrack> {
  v.pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(|sec| sec.pointer("/itemSectionRenderer/contents").and_then(Value::as_array))
    .flatten()
    .filter_map(|c| c.get("videoRenderer"))
    .filter_map(|r| {
      Some(yt_track(
        r.get("videoId")?.as_str()?,
        s(r, "/title/runs/0/text")?,
        s(r, "/ownerText/runs/0/text").unwrap_or_default(),
        clock_ms(&s(r, "/lengthText/simpleText")?), // live streams have no length: skipped
      ))
    })
    .collect()
}

fn parse_radio(v: &Value) -> Vec<WebTrack> {
  v.pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents")
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(|c| c.get("playlistPanelVideoRenderer"))
    .filter_map(|r| {
      let mut t = yt_track(
        r.get("videoId")?.as_str()?,
        s(r, "/title/runs/0/text")?,
        s(r, "/longBylineText/runs/0/text").unwrap_or_default(),
        clock_ms(&s(r, "/lengthText/runs/0/text")?),
      );
      // YouTube Music serves square album art here
      if let Some(a) = r.pointer("/thumbnail/thumbnails").and_then(Value::as_array).and_then(|a| a.last()).and_then(|x| s(x, "/url")) {
        t.art = Some(upsize(&a));
      }
      Some(t)
    })
    .collect()
}

/// Best transcoding: progressive mp3, else HLS aac, else any HLS. Returns (kind, api url).
fn pick_transcoding(tcs: &[Value]) -> Option<(&'static str, String)> {
  let find = |proto: &str, mime: Option<&str>| {
    tcs
      .iter()
      .find(|c| s(c, "/format/protocol").as_deref() == Some(proto) && mime.is_none_or(|m| s(c, "/format/mime_type").is_some_and(|x| x.starts_with(m))))
      .and_then(|c| s(c, "/url"))
  };
  find("progressive", Some("audio/mpeg"))
    .map(|u| ("progressive", u))
    .or_else(|| find("hls", Some("audio/mp4")).map(|u| ("hls", u)))
    .or_else(|| find("hls", None).map(|u| ("hls", u)))
}

fn parse_sc(v: &Value) -> Vec<WebTrack> {
  v.get("collection")
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(|t| {
      let (kind, url) = pick_transcoding(t.pointer("/media/transcodings")?.as_array()?)?;
      let auth = s(t, "/track_authorization").unwrap_or_default();
      Some(WebTrack {
        id: t.get("id")?.as_i64()?.to_string(),
        provider: "soundcloud".into(),
        title: s(t, "/title")?,
        artist: s(t, "/user/username").unwrap_or_default(),
        album: None,
        art: s(t, "/artwork_url").or_else(|| s(t, "/user/avatar_url")).map(|u| u.replace("-large", "-t300x300")),
        duration_ms: t.get("duration").and_then(Value::as_u64).unwrap_or(0),
        uri: format!("sc|{kind}|{auth}|{url}"), // everything needed to resolve the stream later
      })
    })
    .collect()
}

/// One yt-dlp `--flat-playlist -j` line per result (fallback when the native search fails).
fn parse_entries(stdout: &str, source: &str) -> Vec<WebTrack> {
  stdout
    .lines()
    .filter_map(|l| serde_json::from_str::<Value>(l).ok())
    .filter_map(|v| {
      let id = v.get("id").map(|i| i.as_str().map(str::to_owned).unwrap_or_else(|| i.to_string()))?;
      let title = s(&v, "/title")?;
      let artist = s(&v, "/channel").or_else(|| s(&v, "/uploader")).unwrap_or_default();
      let ms = (v.get("duration").and_then(Value::as_f64).unwrap_or(0.0) * 1000.0) as u64;
      if source == "youtube" {
        return Some(yt_track(&id, title, artist, ms));
      }
      let thumb = v.pointer("/thumbnails").and_then(Value::as_array).and_then(|a| a.last()).and_then(|t| s(t, "/url"));
      Some(WebTrack {
        uri: s(&v, "/webpage_url").or_else(|| s(&v, "/url"))?, // yt-dlp resolves this one, no "sc|" prefix
        id,
        provider: source.into(),
        title,
        artist,
        album: None,
        art: s(&v, "/thumbnail").or(thumb),
        duration_ms: ms,
      })
    })
    .collect()
}

// ---------- yt-dlp: locate, auto-install (checksum verified), auto-update ----------

fn cmd(p: &Path) -> Command {
  let mut c = Command::new(p);
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing over the app
  }
  c.arg("--no-warnings");
  c
}

fn run(mut c: Command) -> Result<String, String> {
  let out = c.output().map_err(|e| format!("could not run yt-dlp: {e}"))?;
  if !out.status.success() {
    let err = String::from_utf8_lossy(&out.stderr);
    return Err(err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("yt-dlp failed").trim().to_string());
  }
  Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn runs(p: &Path) -> bool {
  let mut c = cmd(p);
  c.arg("--version");
  c.output().map(|o| o.status.success()).unwrap_or(false)
}

fn managed_path(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(app.path().app_data_dir().map_err(e2s)?.join("bin").join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" }))
}

/// Downloads the official release binary and refuses to install it unless it matches the release's SHA2-256SUMS.
async fn download_ytdlp(http: &reqwest::Client, dest: &Path) -> Result<(), String> {
  let asset = if cfg!(windows) {
    "yt-dlp.exe"
  } else if cfg!(target_os = "macos") {
    "yt-dlp_macos"
  } else {
    "yt-dlp_linux"
  };
  let base = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
  let sums = http.get(format!("{base}/SHA2-256SUMS")).send().await.map_err(e2s)?.error_for_status().map_err(e2s)?.text().await.map_err(e2s)?;
  let want = sums
    .lines()
    .find_map(|l| {
      let mut p = l.split_whitespace();
      let (h, n) = (p.next()?, p.next()?);
      (n.trim_start_matches('*') == asset).then(|| h.to_lowercase())
    })
    .ok_or("no checksum published for this platform")?;
  let bytes = http
    .get(format!("{base}/{asset}"))
    .timeout(Duration::from_secs(300))
    .send()
    .await
    .map_err(e2s)?
    .error_for_status()
    .map_err(e2s)?
    .bytes()
    .await
    .map_err(e2s)?;
  if format!("{:x}", Sha256::digest(&bytes)) != want {
    return Err("yt-dlp download failed its checksum, not installing it".into());
  }
  std::fs::create_dir_all(dest.parent().ok_or("bad path")?).map_err(e2s)?;
  let tmp = dest.with_extension("part");
  std::fs::write(&tmp, &bytes).map_err(e2s)?;
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(e2s)?;
  }
  std::fs::rename(&tmp, dest).map_err(e2s)
}

/// yt-dlp's own self-update, at most once a day, only for the copy we installed.
fn maybe_update(exe: PathBuf) {
  tauri::async_runtime::spawn_blocking(move || {
    let stamp = exe.with_extension("stamp");
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let last = std::fs::read_to_string(&stamp).ok().and_then(|t| t.trim().parse::<u64>().ok()).unwrap_or(0);
    if now.saturating_sub(last) < 86_400 {
      return;
    }
    let _ = std::fs::write(&stamp, now.to_string());
    let mut c = cmd(&exe);
    c.arg("-U");
    let _ = c.output();
  });
}

fn has_node() -> bool {
  static NODE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
  *NODE.get_or_init(|| cmd(Path::new("node")).arg("--version").output().map(|o| o.status.success()).unwrap_or(false))
}

fn ytdlp_once(exe: &Path, url: &str, browser: Option<&str>, fmt: &str, client: Option<&str>) -> Result<Stream, String> {
  let mut c = cmd(exe);
  let copy = if browser.is_none() { crate::ytlogin::temp_copy() } else { None }; // the saved sign-in, if any
  if let Some(b) = browser {
    c.args(["--cookies-from-browser", b]); // lets yt-dlp pass YouTube's "confirm you're not a bot" check
  } else if let Some(j) = &copy {
    c.args(["--cookies"]).arg(j);
  }
  if has_node() {
    c.args(["--js-runtimes", "node"]); // YouTube only lists real formats once yt-dlp can run its JS challenge (deno or node)
  }
  if let Some(cl) = client {
    c.args(["--extractor-args", &format!("youtube:player_client={cl}")]);
  }
  c.args(["--no-config", "--socket-timeout", "8", "--retries", "1", "-g", "--force-ipv4", "-f", fmt, "--no-playlist", "--", url]); // no user config in the way, no endless hangs
  let out = run(c);
  if let Some(j) = copy {
    let _ = std::fs::remove_file(j);
  }
  out?.lines().next().map(|u| Stream { url: u.to_string(), hls: u.contains(".m3u8") || u.contains("/hls_playlist/") }).ok_or_else(|| "yt-dlp returned no stream".to_string())
}

/// The browser whose cookies got past the bot check last time (so later songs don't retry the others).
static GOOD_BROWSER: Mutex<Option<&'static str>> = Mutex::new(None);

/// `client`: which YouTube client yt-dlp should pose as. The default one often hands out links that answer "403" (they need a
/// proof-of-origin token); "web_creator" gives links that play, so Vi tries it first.
fn ytdlp_stream(exe: &Path, url: &str, cookies: &Option<String>, fmt: &str, client: Option<&str>) -> Result<Stream, String> {
  if let Some(b) = cookies.as_deref().filter(|b| BROWSERS.contains(b)) {
    return ytdlp_once(exe, url, Some(b), fmt, client); // the user picked one in Settings
  }
  let remembered = *GOOD_BROWSER.lock().unwrap();
  let first = ytdlp_once(exe, url, remembered, fmt, client);
  let blocked = |e: &str| e.contains("not a bot") || e.contains("Sign in");
  match first {
    Err(e) if blocked(&e) => {
      // YouTube wants a signed-in browser: quietly try the ones installed here (Firefox works best on Windows)
      for b in ["firefox", "edge", "chrome", "brave"].into_iter().filter(|b| Some(*b) != remembered) {
        if let Ok(s) = ytdlp_once(exe, url, Some(b), fmt, client) {
          *GOOD_BROWSER.lock().unwrap() = Some(b);
          return Ok(s);
        }
      }
      Err(format!("{e} (tried your browsers' cookies too: sign in to YouTube in Firefox, or pick a browser in Settings)"))
    }
    other => other,
  }
}

impl Media {
  pub fn new() -> Self {
    Self {
      fg: tokio::sync::Semaphore::new(2),
      bg: tokio::sync::Semaphore::new(2),
      http: reqwest::Client::builder().user_agent(UA).timeout(Duration::from_secs(20)).local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)).build().expect("http client"),
      streams: Mutex::new(HashMap::new()),
      sc_id: tokio::sync::Mutex::new(None),
      visitor: tokio::sync::Mutex::new(None),
      ytdlp: tokio::sync::Mutex::new(None),
    }
  }

  async fn post(&self, url: &str, body: Value) -> Result<Value, String> {
    self.http.post(url).json(&body).send().await.map_err(e2s)?.error_for_status().map_err(e2s)?.json().await.map_err(e2s)
  }

  /// A GET listed with a plain user agent (front-end pages and public JSON, e.g. import scraping).
  async fn get_text(&self, url: &str, referer: Option<&str>) -> Result<String, String> {
    let mut req = self.http.get(url).header("Accept-Language", "en-US,en;q=0.9");
    if let Some(r) = referer {
      req = req.header("Referer", r);
    }
    let res = req.send().await.map_err(e2s)?;
    if res.status().as_u16() == 403 {
      return Err("the site refused the request (403); it may be private".into());
    }
    if res.status().as_u16() == 429 {
      return Err("the site rate limited us (429); try again in a moment".into());
    }
    res.error_for_status().map_err(e2s)?.text().await.map_err(e2s)
  }

  async fn yt_search(&self, q: &str) -> Result<Vec<WebTrack>, String> {
    // songs from YouTube Music first: proper titles, artists, albums and square cover art
    let songs = json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}},"query":q,"params":"EgWKAQIIAWoMEA4QChADEAQQCRAF"});
    if let Ok(v) = self.post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", songs).await {
      let mut t = parse_ytm_search(&v);
      if !t.is_empty() {
        // the first page holds about 20 songs: take the next page too
        if let Some(tok) = find_continuation(&v).as_deref() {
          let more = json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}}});
          if let Ok(p2) = self.post(&format!("https://music.youtube.com/youtubei/v1/search?ctoken={tok}&continuation={tok}&type=next&prettyPrint=false"), more).await {
            for x in parse_ytm_search(&p2) {
              if !t.iter().any(|y| y.id == x.id) {
                t.push(x);
              }
            }
          }
        }
        return Ok(t);
      }
    }
    let body = json!({"context":{"client":{"clientName":"WEB","clientVersion":"2.20250101.00.00","hl":"en","gl":"US"}},"query":q,"params":"EgIQAQ%3D%3D"});
    Ok(parse_yt_search(&self.post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", body).await?))
  }

  async fn sc_refresh_id(&self) -> Result<String, String> {
    let html = self.http.get("https://soundcloud.com").send().await.map_err(e2s)?.text().await.map_err(e2s)?;
    let scripts: Vec<String> = Regex::new(r#"https://a-v2\.sndcdn\.com/assets/[^"' ]+\.js"#).unwrap().find_iter(&html).map(|m| m.as_str().to_string()).collect();
    let re = Regex::new(r#"client_id\s*[:=]\s*"([A-Za-z0-9]{32})""#).unwrap();
    for u in scripts.iter().rev() {
      let Ok(r) = self.http.get(u).send().await else { continue };
      let Ok(t) = r.text().await else { continue };
      if let Some(c) = re.captures(&t) {
        let id = c[1].to_string();
        *self.sc_id.lock().await = Some(id.clone());
        return Ok(id);
      }
    }
    Err("could not get a SoundCloud client id".into())
  }

  async fn sc_id(&self) -> Result<String, String> {
    let cached = self.sc_id.lock().await.clone();
    match cached {
      Some(i) => Ok(i),
      None => self.sc_refresh_id().await,
    }
  }

  /// GET with the scraped client_id; one automatic re-scrape if SoundCloud rotated it.
  async fn sc_json(&self, url: &str, extra: &[(&str, &str)]) -> Result<Value, String> {
    for attempt in 0..2 {
      let id = if attempt == 0 { self.sc_id().await? } else { self.sc_refresh_id().await? };
      let mut params = vec![("client_id", id.as_str())];
      params.extend_from_slice(extra);
      let r = self.http.get(url).query(&params).send().await.map_err(e2s)?;
      if attempt == 0 && matches!(r.status().as_u16(), 401 | 403) {
        continue;
      }
      return r.error_for_status().map_err(e2s)?.json().await.map_err(e2s);
    }
    Err("SoundCloud refused the request".into())
  }

  /// Fast path for YouTube songs: ask the player endpoint directly (what the mobile and TV apps do) instead of starting yt-dlp.
  /// Takes well under a second. Any problem (age gate, bot check, a client YouTube stopped serving) returns Err and the caller
  /// falls back to yt-dlp.
  /// An anonymous visitor id from YouTube's home page. Sent with the player request it makes the request look like an ordinary
  /// first-time visitor, which is what gets past the "confirm you're not a bot" check for anonymous clients.
  async fn visitor_id(&self) -> Option<String> {
    let mut g = self.visitor.lock().await;
    if let Some((at, v)) = g.as_ref() {
      if at.elapsed() < Duration::from_secs(25 * 60) {
        return Some(v.clone());
      }
    }
    let page = self.http.get("https://www.youtube.com/").header("Accept-Language", "en-US,en;q=0.9").header("User-Agent", crate::proxy::gv_ua("")).timeout(Duration::from_secs(5)).send().await.ok()?.text().await.ok()?;
    let at = page.find("\"visitorData\":\"")? + 15;
    let v: String = page[at..].chars().take_while(|c| *c != '"').collect();
    if v.len() < 20 {
      return None;
    }
    *g = Some((Instant::now(), v.clone()));
    Some(v)
  }

  async fn yt_direct(&self, uri: &str) -> Result<Stream, String> {
    let id = reqwest::Url::parse(uri).ok().and_then(|u| u.query_pairs().find(|(k, _)| k == "v").map(|(_, v)| v.into_owned())).ok_or("not a watch link")?;
    // (client name, id, version, extra client fields, user agent): the same agents the proxy sends back (see proxy::gv_ua)
    let clients: [(&str, &str, &str, Value, &str); 2] = [
      ("ANDROID_VR", "28", "1.61.48", json!({"deviceMake":"Oculus","deviceModel":"Quest 3","androidSdkVersion":32,"osName":"Android","osVersion":"12L"}), "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"),
      ("TVHTML5_SIMPLY_EMBEDDED_PLAYER", "85", "2.0", json!({}), "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36"),
    ];
    let mut errs: Vec<String> = vec![];
    let visitor = self.visitor_id().await;
    for (name, cid, ver, extra, ua) in clients {
      let mut client = json!({"clientName": name, "clientVersion": ver, "hl": "en", "gl": "US", "userAgent": ua});
      if let Some(v) = &visitor {
        client["visitorData"] = json!(v);
      }
      if let (Some(c), Some(x)) = (client.as_object_mut(), extra.as_object()) {
        c.extend(x.clone());
      }
      let mut ctx = json!({"client": client});
      if name.starts_with("TVHTML5") {
        ctx["thirdParty"] = json!({"embedUrl": "https://www.youtube.com/"});
      }
      let body = json!({"videoId": id, "context": ctx, "contentCheckOk": true, "racyCheckOk": true});
      let r = self.http.post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").header("User-Agent", ua).header("X-YouTube-Client-Name", cid).header("X-YouTube-Client-Version", ver).header("X-Goog-Visitor-Id", visitor.as_deref().unwrap_or("")).timeout(Duration::from_secs(5)).json(&body).send().await;
      let v: Value = match r {
        Ok(r) if r.status().is_success() => r.json().await.map_err(e2s)?,
        Ok(r) => { errs.push(format!("{name}: status {}", r.status())); continue }
        Err(e) => { errs.push(format!("{name}: {e}")); continue }
      };
      let status = s(&v, "/playabilityStatus/status").unwrap_or_default();
      if status != "OK" {
        errs.push(format!("{name}: {status} {}", s(&v, "/playabilityStatus/reason").unwrap_or_default()));
        continue;
      }
      let mut audio: Vec<&Value> = v.pointer("/streamingData/adaptiveFormats").and_then(Value::as_array).into_iter().flatten()
        .filter(|f| f.get("url").is_some() && s(f, "/mimeType").is_some_and(|m| m.starts_with("audio/")))
        .collect();
      // AAC in an mp4 plays everywhere; otherwise take Opus. Best bitrate first.
      audio.sort_by_key(|f| (!s(f, "/mimeType").is_some_and(|m| m.contains("mp4")), std::cmp::Reverse(f.get("bitrate").and_then(Value::as_u64).unwrap_or(0))));
      let Some(url) = audio.first().and_then(|f| s(f, "/url")) else { errs.push(format!("{name}: no direct audio link")); continue };
      if self.probe(&url).await {
        return Ok(Stream { url, hls: false });
      }
      errs.push(format!("{name}: link refused (403)"));
    }
    Err(errs.join(" | "))
  }

  async fn sc_resolve(&self, uri: &str) -> Result<Stream, String> {
    let mut p = uri.splitn(4, '|').skip(1);
    let (kind, auth, url) = (p.next().ok_or("bad uri")?, p.next().ok_or("bad uri")?, p.next().ok_or("bad uri")?);
    let v = self.sc_json(url, &[("track_authorization", auth)]).await?;
    Ok(Stream { url: s(&v, "/url").ok_or("SoundCloud returned no stream")?, hls: kind == "hls" })
  }

  async fn ensure_ytdlp(&self, app: &AppHandle, custom: &Option<String>) -> Result<PathBuf, String> {
    if let Some(c) = custom.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
      return Ok(PathBuf::from(c));
    }
    let mut slot = self.ytdlp.lock().await;
    if let Some(p) = slot.as_ref() {
      return Ok(p.clone());
    }
    let managed = managed_path(app)?;
    let found = if managed.exists() {
      managed.clone()
    } else if tauri::async_runtime::spawn_blocking(|| runs(Path::new("yt-dlp"))).await.unwrap_or(false) {
      PathBuf::from("yt-dlp")
    } else {
      let _ = app.emit("vinyl-status", "Setting up yt-dlp (one-time download)…");
      let r = download_ytdlp(&self.http, &managed).await;
      let _ = app.emit("vinyl-status", "");
      r?;
      managed.clone()
    };
    if found == managed {
      maybe_update(found.clone());
    }
    *slot = Some(found.clone());
    Ok(found)
  }

  /// Does the CDN accept this link? (A 403 here means the player would get "no supported source".)
  async fn probe(&self, url: &str) -> bool {
    match self.http.get(url).header("User-Agent", crate::proxy::gv_ua(url)).header("Range", "bytes=0-0").timeout(Duration::from_secs(8)).send().await {
      Ok(r) => matches!(r.status().as_u16(), 200 | 206),
      Err(_) => true, // can't tell (offline hiccup): let the player try
    }
  }

  /// Freshly issued YouTube links often answer "403" for the first few seconds and then work, so a refusal is retried
  /// (up to ~8 s) before the link is given up on.
  async fn probe_wait(&self, url: &str) -> bool {
    for i in 0..9 {
      if self.probe(url).await {
        return true;
      }
      if i < 8 {
        tokio::time::sleep(Duration::from_secs(1)).await;
      }
    }
    false
  }

  /// Asks yt-dlp for a link, trying the client that works first and checking the link before handing it out.
  async fn resolve_yt(&self, exe: PathBuf, url: String, cookies: Option<String>, fmt: String, clients: &[Option<&'static str>], fg: bool) -> Result<Stream, String> {
    let _turn = if fg { self.fg.acquire().await } else { self.bg.acquire().await }.map_err(e2s)?;
    let mut last = "yt-dlp found no stream".to_string();
    for &client in clients {
      let (e, u, c, f) = (exe.clone(), url.clone(), cookies.clone(), fmt.clone());
      match tauri::async_runtime::spawn_blocking(move || ytdlp_stream(&e, &u, &c, &f, client)).await.map_err(e2s)? {
        Ok(s) if self.probe_wait(&s.url).await => return Ok(s),
        Ok(_) => last = "YouTube refused the stream link (403)".to_string(),
        Err(e) => last = e,
      }
    }
    Err(last)
  }

  /// Finds the official music video for a song (YouTube Music only has the audio version) and resolves a playable
  /// progressive mp4 (picture + sound in one URL) at most `height` pixels tall.
  async fn resolve_video(&self, app: &AppHandle, title: &str, artist: &str, duration_ms: u64, height: u32, store: bool, bin: &Option<String>, cookies: &Option<String>) -> Result<Stream, String> {
    let key = format!("video|{title}|{artist}|{height}");
    // played before (360p clips are kept on disk): no search, no yt-dlp
    if let Some(name) = crate::audiocache::dir(app).and_then(|d| crate::audiocache::find(&d, &key)) {
      return Ok(Stream { url: format!("cache:{name}"), hls: false });
    }
    if let Some((at, st)) = self.streams.lock().unwrap().get(&key) {
      if at.elapsed() < STREAM_TTL {
        return Ok(st.clone());
      }
    }
    // YouTube Music's "Videos" search knows which result is the official music video (and which is an upload, a lyric video...)
    let body = json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}},"query":format!("{artist} {title}"),"params":"EgWKAQIQAWoMEA4QChADEAQQCRAF"});
    let hits = parse_ytm_videos(&self.post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", body).await?);
    let id = pick_music_video(title, artist.split([',', '&']).next().unwrap_or(artist).trim(), duration_ms, &hits).ok_or("no official music video found for this song")?;
    let best = yt_track(&id, title.to_string(), artist.to_string(), 0);
    let exe = self.ensure_ytdlp(app, bin).await?;
    // 360p: one plain file (picture + sound) that can be kept on disk. 720p / 1080p: YouTube only hands those out as streaming
    // playlists (played through hls.js, nothing kept). If the HD kind fails, fall back to the plain file.
    let plain = (best.uri.clone(), cookies.clone(), "b[protocol=https][height<=360]/18".to_string());
    let st = if height > 360 {
      let hd = format!("b[protocol=m3u8_native][height<={height}]/b[protocol=m3u8][height<={height}]");
      match self.resolve_yt(exe.clone(), best.uri.clone(), cookies.clone(), hd, &[Some("web_safari")], false).await {
        Ok(s) if s.hls => s,
        _ => self.resolve_yt(exe, plain.0, plain.1, plain.2, &[Some("web_creator"), None], false).await?,
      }
    } else {
      self.resolve_yt(exe, plain.0, plain.1, plain.2, &[Some("web_creator"), None], false).await?
    };
    if store && !st.hls {
      if let (Some(dir), Some(_)) = (crate::audiocache::dir(app), Some(())) {
        tauri::async_runtime::spawn(crate::audiocache::store(self.http.clone(), st.url.clone(), dir, key.clone()));
      }
    }
    self.streams.lock().unwrap().insert(key, (Instant::now(), st.clone()));
    Ok(st)
  }

  async fn resolve(&self, app: &AppHandle, uri: &str, bin: &Option<String>, cookies: &Option<String>, fg: bool) -> Result<Stream, String> {
    // a song you already played is on disk: no YouTube, no waiting
    if let Some(name) = crate::audiocache::dir(app).and_then(|d| crate::audiocache::find(&d, uri)) {
      return Ok(Stream { url: format!("cache:{name}"), hls: false });
    }
    if let Some((at, st)) = self.streams.lock().unwrap().get(uri) {
      if at.elapsed() < STREAM_TTL {
        return Ok(st.clone());
      }
    }
    let st = if uri.starts_with("sc|") {
      self.sc_resolve(uri).await?
    } else if uri.starts_with("https://") {
      // when YouTube asks anonymous clients to sign in, skip the direct lookup for a while instead of paying for it on every song
      let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
      let direct = if now < DIRECT_OFF_UNTIL.load(std::sync::atomic::Ordering::Relaxed) { Err("paused after a bot check".to_string()) } else { self.yt_direct(uri).await };
      match direct {
        Ok(st) => st,
        Err(e) => {
          if e.contains("not a bot") || e.contains("LOGIN_REQUIRED") {
            DIRECT_OFF_UNTIL.store(now + 15 * 60, std::sync::atomic::Ordering::Relaxed);
          }
          eprintln!("[vi]   direct lookup failed ({e}), using yt-dlp");
          let exe = self.ensure_ytdlp(app, bin).await?;
          let (u, c) = (uri.to_string(), cookies.clone());
          self.resolve_yt(exe, u, c, "bestaudio/best".to_string(), &[Some("web_creator"), None, Some("android_vr")], fg).await?
        }
      }
    } else {
      return Err("unsupported track".into());
    };
    let mut g = self.streams.lock().unwrap();
    g.retain(|_, (at, _)| at.elapsed() < STREAM_TTL);
    g.insert(uri.to_string(), (Instant::now(), st.clone()));
    Ok(st)
  }
}

// ---------- commands ----------

/// Pre-warms yt-dlp (downloads it if needed) and returns its version.
#[tauri::command]
pub async fn yt_setup(app: AppHandle, media: State<'_, Media>, bin: Option<String>) -> Result<String, String> {
  let exe = media.ensure_ytdlp(&app, &bin).await?;
  tauri::async_runtime::spawn_blocking(move || {
    let mut c = cmd(&exe);
    c.arg("--version");
    run(c).map(|v| v.trim().to_string())
  })
  .await
  .map_err(e2s)?
}

#[tauri::command]
pub async fn yt_search(app: AppHandle, media: State<'_, Media>, query: String, source: String, bin: Option<String>) -> Result<Vec<WebTrack>, String> {
  let prefix = match source.as_str() {
    "youtube" => "ytsearch",
    "soundcloud" => "scsearch",
    _ => return Err("unknown source".into()),
  };
  let native = if source == "youtube" {
    media.yt_search(&query).await
  } else {
    media.sc_json("https://api-v2.soundcloud.com/search/tracks", &[("q", &query), ("limit", "50")]).await.map(|v| parse_sc(&v))
  };
  if let Ok(t) = native {
    if !t.is_empty() {
      return Ok(t);
    }
  }
  // fallback: let yt-dlp search (slower, but independent of the site's internals)
  let exe = media.ensure_ytdlp(&app, &bin).await?;
  tauri::async_runtime::spawn_blocking(move || {
    let mut c = cmd(&exe);
    // the query is part of the "ytsearch20:..." value, so it can never be read as an option
    c.args(["-j", "--flat-playlist", "--skip-download", &format!("{prefix}20:{query}")]);
    run(c).map(|out| parse_entries(&out, &source))
  })
  .await
  .map_err(e2s)?
}

/// Direct audio URL (cached). `hls` tells the frontend to play it through hls.js.
#[tauri::command]
pub async fn yt_stream(app: AppHandle, media: State<'_, Media>, uri: String, bin: Option<String>, cookies: Option<String>) -> Result<Stream, String> {
  let t0 = std::time::Instant::now();
  let r = media.resolve(&app, &uri, &bin, &cookies, true).await;
  eprintln!("[vi] stream {} -> {} in {} ms", uri.chars().take(14).collect::<String>(), match &r { Ok(s) if s.hls => "playlist", Ok(s) if s.url.starts_with("cache:") => "cached file", Ok(_) => "file", Err(_) => "ERROR" }, t0.elapsed().as_millis());
  if let Err(e) = &r { eprintln!("[vi]   {e}"); }
  let s = r?;
  // being played: keep a copy for next time (only plain files; the folder is capped and cleaned oldest-first)
  if !s.hls && !s.url.starts_with("cache:") && (uri.starts_with("https://") || uri.starts_with("sc|")) {
    if let Some(dir) = crate::audiocache::dir(&app) {
      tauri::async_runtime::spawn(crate::audiocache::store(media.http.clone(), s.url.clone(), dir, uri));
    }
  }
  Ok(s)
}

/// Fallback for a SoundCloud streaming playlist that will not play live: download it whole into the song cache as a plain
/// .aac / .mp3 and hand back that file. Slower to start (a few seconds) but it cannot stall on a segment mid-song.
#[tauri::command]
pub async fn sc_file(app: AppHandle, media: State<'_, Media>, uri: String) -> Result<Stream, String> {
  if !uri.starts_with("sc|") { return Err("not a SoundCloud song".into()) }
  let dir = crate::audiocache::dir(&app).ok_or("no cache folder")?;
  if let Some(name) = crate::audiocache::find(&dir, &uri) { return Ok(Stream { url: format!("cache:{name}"), hls: false }) }
  let st = media.sc_resolve(&uri).await?;
  if !st.hls { return Ok(st) }
  tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
  let stem = crate::audiocache::stem(&uri);
  let tmp = dir.join(format!("{stem}.part"));
  let ext = download_hls(&media.http, &st.url, &tmp, &|_| {}).await.inspect_err(|_| { let _ = std::fs::remove_file(&tmp); })?;
  let name = format!("{stem}.{ext}");
  tokio::fs::rename(&tmp, dir.join(&name)).await.map_err(|e| e.to_string())?;
  Ok(Stream { url: format!("cache:{name}"), hls: false })
}

/// Picture + sound URL of a song's official music video (see `resolve_video`).
#[tauri::command]
pub async fn yt_video(app: AppHandle, media: State<'_, Media>, title: String, artist: String, duration_ms: u64, height: u32, store: Option<bool>, bin: Option<String>, cookies: Option<String>) -> Result<Stream, String> {
  media.resolve_video(&app, &title, &artist, duration_ms, height.clamp(144, 1080), store.unwrap_or(false), &bin, &cookies).await
}

/// Browsers installed here: (name, yt-dlp spec). Firefox first (its cookie file can be read while it runs).
fn installed_browsers() -> Vec<(&'static str, String)> {
  let dir = |var: &str, rel: &str| std::env::var(var).ok().map(|d| std::path::PathBuf::from(d).join(rel)).filter(|p| p.is_dir());
  let mut v: Vec<(&'static str, String)> = vec![];
  if dir("APPDATA", "Mozilla/Firefox/Profiles").is_some() { v.push(("Firefox", "firefox".into())) }
  if dir("LOCALAPPDATA", "Perplexity/Comet/User Data").is_some() {
    v.push(("Comet", format!("chromium:{}", dir("LOCALAPPDATA", "Perplexity/Comet/User Data").unwrap().display())));
  }
  if dir("LOCALAPPDATA", "Microsoft/Edge/User Data").is_some() { v.push(("Edge", "edge".into())) }
  if dir("LOCALAPPDATA", "Google/Chrome/User Data").is_some() { v.push(("Chrome", "chrome".into())) }
  if dir("LOCALAPPDATA", "BraveSoftware/Brave-Browser/User Data").is_some() { v.push(("Brave", "brave".into())) }
  if dir("APPDATA", "Opera Software/Opera Stable").is_some() { v.push(("Opera", "opera".into())) }
  if dir("LOCALAPPDATA", "Vivaldi/User Data").is_some() { v.push(("Vivaldi", "vivaldi".into())) }
  v
}

/// Names of the browsers found on this PC (for the "pick your browser" list).
#[tauri::command]
pub fn yt_browsers() -> Vec<String> {
  installed_browsers().into_iter().map(|(n, _)| n.to_string()).collect()
}

/// "Use my browser": copies the YouTube login of `browser` (or, with None, the first browser that has one) into Vi's cookie file.
#[tauri::command]
pub async fn yt_signin_browser(app: AppHandle, media: State<'_, Media>, bin: Option<String>, browser: Option<String>) -> Result<String, String> {
  let exe = media.ensure_ytdlp(&app, &bin).await?;
  let jar = app.path().app_data_dir().map_err(e2s)?.join("yt-cookies.txt");
  let _ = std::fs::create_dir_all(jar.parent().unwrap());
  let candidates: Vec<_> = installed_browsers().into_iter().filter(|(n, _)| browser.as_deref().map_or(true, |b| b.eq_ignore_ascii_case(n))).collect();
  if candidates.is_empty() {
    return Err(format!("{} wasn't found on this PC", browser.unwrap_or_else(|| "No browser".into())));
  }
  let mut last = String::new();
  for (label, spec) in candidates {
    let (e, j) = (exe.clone(), jar.clone());
    let (found, err) = tauri::async_runtime::spawn_blocking(move || {
      let _ = std::fs::remove_file(&j);
      let mut c = cmd(&e);
      c.args(crate::ytlogin::export_args(&spec, &j));
      let out = c.output();
      let err = out.map(|o| String::from_utf8_lossy(&o.stderr).to_string()).unwrap_or_default();
      (crate::ytlogin::has_login(&std::fs::read_to_string(&j).unwrap_or_default()), err)
    })
    .await
    .map_err(e2s)?;
    if found {
      return Ok(label.to_string());
    }
    // say why, in plain words
    last = if err.contains("Could not copy") {
      format!("{label} is open and locks its cookies: close {label} completely and try again, or use \"Sign in with Google\"")
    } else if err.contains("DPAPI") || err.contains("decrypt") {
      format!("{label} stores its login in a way Vi can't read: use \"Sign in with Google\" instead")
    } else {
      format!("{label} isn't signed in to YouTube")
    };
  }
  let _ = std::fs::remove_file(&jar);
  Err(last)
}

/// Drop remembered stream URLs for a song (a stale or refused link), so the next try asks again.
#[tauri::command]
pub fn yt_forget(media: State<'_, Media>, uri: String) {
  media.streams.lock().unwrap().retain(|k, _| *k != uri && !k.starts_with("video|"));
}

/// Resolve in the background so the next track starts instantly.
#[tauri::command]
pub async fn yt_prefetch(app: AppHandle, media: State<'_, Media>, uri: String, keep: Option<bool>, bin: Option<String>, cookies: Option<String>) -> Result<(), String> {
  let s = media.resolve(&app, &uri, &bin, &cookies, keep == Some(true)).await?;
  // `keep` (the DJ's next song): also download the file now, so it starts at once when its turn comes (streaming playlists can't be kept)
  if keep == Some(true) && !s.hls && !s.url.starts_with("cache:") && (uri.starts_with("https://") || uri.starts_with("sc|")) {
    if let Some(dir) = crate::audiocache::dir(&app) {
      tauri::async_runtime::spawn(crate::audiocache::store(media.http.clone(), s.url.clone(), dir, uri));
    }
  }
  Ok(())
}

/// YouTube Music radio for a video: what plays next if you let it run. This is the recommendation engine.
#[tauri::command]
pub async fn yt_radio(media: State<'_, Media>, video_id: String) -> Result<Vec<WebTrack>, String> {
  let body = json!({
    "context": {"client": {"clientName": "WEB_REMIX", "clientVersion": "1.20250101.01.00", "hl": "en", "gl": "US"}},
    "videoId": video_id, "playlistId": format!("RDAMVM{video_id}"), "isAudioOnly": true
  });
  Ok(parse_radio(&media.post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false", body).await?))
}

#[derive(Serialize)]
pub struct ScShelf {
  title: String,
  tracks: Vec<WebTrack>,
}

/// SoundCloud's home page: what is trending, then its trending-by-genre playlists. (The old "top charts" endpoint answers 404 now.)
#[tauri::command]
pub async fn sc_shelves(media: State<'_, Media>) -> Result<Vec<ScShelf>, String> {
  sc_shelves_of(&media).await
}

async fn sc_shelves_of(m: &Media) -> Result<Vec<ScShelf>, String> {
  let trending = async {
    let v = m.sc_json("https://api-v2.soundcloud.com/charts", &[("kind", "trending"), ("genre", "soundcloud:genres:all-music"), ("limit", "24")]).await.ok()?;
    let tracks: Vec<Value> = v.get("collection").and_then(Value::as_array).into_iter().flatten().filter_map(|i| i.get("track").cloned()).collect();
    Some(ScShelf { title: "Trending on SoundCloud".into(), tracks: parse_sc(&json!({ "collection": tracks })) })
  };
  let genres = async {
    let sel = m.sc_json("https://api-v2.soundcloud.com/mixed-selections", &[("limit", "20")]).await.ok()?;
    let lists: Vec<(String, String)> = sel
      .get("collection")
      .and_then(Value::as_array)?
      .iter()
      .find(|c| s(c, "/urn").is_some_and(|u| u.ends_with("trending-by-genre-playlists")))?
      .pointer("/items/collection")
      .and_then(Value::as_array)?
      .iter()
      .filter(|i| s(i, "/kind").as_deref() == Some("system-playlist"))
      .filter_map(|i| Some((s(i, "/urn")?, s(i, "/title")?)))
      .filter(|(u, _)| !u.ends_with(":all-genres"))
      .take(8)
      .collect();
    let shelves = futures_util::future::join_all(lists.iter().map(|(urn, title)| async move {
      let pl = m.sc_json(&format!("https://api-v2.soundcloud.com/system-playlists/{urn}"), &[]).await.ok()?;
      let ids: Vec<String> = pl.get("tracks")?.as_array()?.iter().take(24).filter_map(|t| t.get("id").and_then(Value::as_i64)).map(|i| i.to_string()).collect();
      let full = m.sc_json("https://api-v2.soundcloud.com/tracks", &[("ids", &ids.join(","))]).await.ok()?;
      let by_id: std::collections::HashMap<String, Value> = full.as_array()?.iter().filter_map(|t| Some((t.get("id")?.as_i64()?.to_string(), t.clone()))).collect();
      let ordered: Vec<Value> = ids.iter().filter_map(|i| by_id.get(i).cloned()).collect(); // keep SoundCloud's order
      Some(ScShelf { title: format!("Trending {title}"), tracks: parse_sc(&json!({ "collection": ordered })) })
    }))
    .await;
    Some(shelves.into_iter().flatten().collect::<Vec<_>>())
  };
  let (t, g) = futures_util::future::join(trending, genres).await;
  Ok(t.into_iter().chain(g.into_iter().flatten()).filter(|x| !x.tracks.is_empty()).collect())
}

/// SoundCloud's "related tracks" for one track: what plays after it. Seeds the home page from what you listened to.
#[tauri::command]
pub async fn sc_related(media: State<'_, Media>, id: String) -> Result<Vec<WebTrack>, String> {
  if !id.chars().all(|c| c.is_ascii_digit()) {
    return Err("bad track id".into());
  }
  let v = media.sc_json(&format!("https://api-v2.soundcloud.com/tracks/{id}/related"), &[("limit", "24")]).await?;
  Ok(parse_sc(&v))
}

/// All tracks of a public SoundCloud playlist/set URL (paginated, any length).
#[tauri::command]
pub async fn sc_playlist_tracks(media: State<'_, Media>, url: String) -> Result<ImportBundle, String> {
  let slug = url.split('?').next().unwrap_or(&url).trim_end_matches('/');
  let u = format!("https://api-v2.soundcloud.com/resolve?url={}", urlencoding_simple(slug));
  let v = media.sc_json(&u, &[]).await?;
  let name = s(&v, "/title").unwrap_or_else(|| "SoundCloud playlist".to_string());
  let cover = s(&v, "/artwork_url").or_else(|| s(&v, "/cover")).map(|u| u.replace("-large", "-t300x300"));
  let id = v.get("id").and_then(Value::as_u64).ok_or("not a SoundCloud playlist")?;
  let mut out = vec![];
  let mut offset: u64 = 0;
  loop {
    let r = media.sc_json(&format!("https://api-v2.soundcloud.com/playlists/{id}/tracks?limit=100&offset={offset}"), &[]).await?;
    let items = r.get("collection").and_then(Value::as_array).cloned().unwrap_or_default();
    let n = items.len();
    let collection: Vec<Value> = items.into_iter().filter_map(|i| {
      let t = i.get("track").or(i.get("song")).or(Some(&i))?;
      if !t.is_object() { return None; }
      let ty = t.get("kind").and_then(Value::as_str).unwrap_or("track");
      if ty != "track" { return None; }
      Some(t.clone())
    }).collect();
    out.extend(parse_sc(&json!({ "collection": collection })));
    if n < 100 { break; }
    offset += n as u64;
    if offset > 100_000 { break; }
  }
  if out.is_empty() {
    return Err("no tracks found in that SoundCloud playlist".into());
  }
  Ok(ImportBundle { name, cover, tracks: out })
}

fn urlencoding_simple(s: &str) -> String {
  let mut out = String::new();
  for b in s.bytes() {
    match char::from(b) {
      'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' | '~' => out.push(b as char),
      _ => out.push_str(&format!("%{b:02X}")),
    }
  }
  out
}

/// A public playlist/album fetched by URL: name, cover and every track the site exposed (any length).
#[derive(Serialize, Clone)]
pub struct ImportBundle {
  name: String,
  cover: Option<String>,
  tracks: Vec<WebTrack>,
}

const SPOTIFY_PATHFINDER_URL: &str = "https://api-partner.spotify.com/pathfinder/v1/query";
const SPOTIFY_FETCH_PLAYLIST_HASH: &str = "8964e8eafb21aa992a7d951d256d83285c04be2105d209262901de70cb97584a";

/// One Pathfinder page: the website's own GraphQL for `fetchPlaylist`, 100 per call.
async fn spotify_pathfinder(media: &Media, token: &str, playlist_id: &str, offset: u64) -> Result<Value, String> {
  let body = json!({
    "variables": { "uri": format!("spotify:playlist:{playlist_id}"), "offset": offset, "limit": 100, "enableWatchFeedEntrypoint": true },
    "operationName": "fetchPlaylist",
    "extensions": { "persistedQuery": { "version": 1, "sha256Hash": SPOTIFY_FETCH_PLAYLIST_HASH } }
  });
  let res = media
    .http
    .post(SPOTIFY_PATHFINDER_URL)
    .header("Authorization", format!("Bearer {token}"))
    .header("Content-Type", "application/json")
    .header("Accept-Language", "en-US,en;q=0.9")
    .header("Referer", "https://open.spotify.com/")
    .json(&body)
    .send()
    .await
    .map_err(e2s)?;
  if !res.status().is_success() {
    return Err(format!("Spotify returned status {}", res.status()));
  }
  res.json().await.map_err(e2s)
}

/// Every track of a Spotify playlist through Pathfinder (100 per page, no cap), like Riff.
async fn spotify_full_playlist(media: &Media, token: &str, playlist_id: &str) -> Result<(Vec<WebTrack>, usize), String> {
  let first = spotify_pathfinder(media, token, playlist_id, 0).await?;
  let content = first.pointer("/data/playlistV2/content").cloned().unwrap_or(Value::Null);
  let items = content.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
  let total = content
    .get("totalCount")
    .and_then(Value::as_u64)
    .map(|n| n as usize)
    .unwrap_or(items.len());
  let mut all = items;
  let mut offset = all.len() as u64;
  let mut guard = 0;
  while offset < total as u64 && { let tmp = guard; guard += 1; tmp < 100 } {
    let page = spotify_pathfinder(media, token, playlist_id, offset).await?;
    let page_items = page
      .pointer("/data/playlistV2/content/items")
      .and_then(Value::as_array)
      .cloned()
      .unwrap_or_default();
    if page_items.is_empty() {
      break;
    }
    offset += page_items.len() as u64;
    all.extend(page_items);
  }
  let tracks: Vec<WebTrack> = all
    .iter()
    .filter_map(|it| {
      let t = it
        .pointer("/itemV2/data")
        .or_else(|| it.pointer("/item/data"))
        .or_else(|| Some(it))?;
      let title = s(t, "/name").unwrap_or_default();
      if title.is_empty() {
        return None;
      }
      let artist = t
        .pointer("/albumOfTrack/artists/items")
        .and_then(Value::as_array)
        .map(|a| {
          a.iter()
            .filter_map(|x| s(x, "/profile/name").or_else(|| s(x, "/name")))
            .collect::<Vec<_>>()
            .join(", ")
        })
        .unwrap_or_default();
      let duration_ms = t
        .pointer("/trackDuration/totalMilliseconds")
        .or_else(|| t.pointer("/duration/totalMilliseconds"))
        .or_else(|| t.pointer("/duration_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
      let cover = t
        .pointer("/albumOfTrack/coverArt/sources")
        .and_then(Value::as_array)
        .and_then(|a| a.last())
        .and_then(|x| s(x, "/url"));
      let uri = s(t, "/uri").unwrap_or_default();
      let id = uri.strip_prefix("spotify:track:").unwrap_or("").to_string();
      if id.is_empty() {
        return None;
      }
      Some(WebTrack {
        id,
        provider: "spotify".into(),
        title,
        artist,
        album: None,
        art: cover,
        duration_ms,
        uri,
      })
    })
    .collect();
  Ok((tracks, total))
}

/// The embed page's embedded JSON -> tracks when there's no session token (first 100).
fn spotify_tracklist_to_tracks(entity: &Value) -> Vec<WebTrack> {
  entity
    .get("trackList")
    .and_then(Value::as_array)
    .map(|list| {
      list
        .iter()
        .take(100)
        .filter_map(|t| {
          let title = s(t, "/title").or_else(|| s(t, "/name")).unwrap_or_default();
          if title.is_empty() {
            return None;
          }
          let duration_ms = t
            .get("duration")
            .and_then(Value::as_u64)
            .or_else(|| t.get("duration_ms").and_then(Value::as_u64))
            .unwrap_or(0);
          let uri = s(t, "/uri").unwrap_or_default();
          let id = uri.strip_prefix("spotify:track:").unwrap_or("").to_string();
          if id.is_empty() {
            return None;
          }
          Some(WebTrack {
            id,
            provider: "spotify".into(),
            title,
            artist: s(t, "/subtitle").or_else(|| s(t, "/artist")).unwrap_or_default(),
            album: None,
            art: s(t, "/image").or_else(|| t.pointer("/coverArt/sources/0/url").and_then(|v| v.as_str().map(str::to_owned))),
            duration_ms,
            uri,
          })
        })
        .collect()
    })
    .unwrap_or_default()
}

/// Last resort: walk the whole embedded JSON collecting every track node (first 100).
fn spotify_walk_tracks(node: &Value, out: &mut Vec<WebTrack>, seen: &mut std::collections::HashSet<String>) {
  match node {
    Value::Object(map) => {
      let uri = s(node, "/uri").unwrap_or_default();
      let title = s(node, "/title").or_else(|| s(node, "/name")).unwrap_or_default();
      let subtitle = s(node, "/subtitle").or_else(|| s(node, "/artist")).unwrap_or_default();
      let duration_ms = node
        .pointer("/duration/totalMilliseconds")
        .or_else(|| node.pointer("/trackDuration/totalMilliseconds"))
        .or_else(|| node.pointer("/duration_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
      let looks_track = uri.starts_with("spotify:track:")
        || node.get("entityType").and_then(Value::as_str) == Some("track")
        || duration_ms > 0;
      if !title.is_empty() && looks_track && (!subtitle.is_empty() || uri.starts_with("spotify:track:")) {
        let key = format!("{}__{}", title.to_lowercase(), subtitle.to_lowercase());
        if seen.insert(key) {
          let id = uri.strip_prefix("spotify:track:").unwrap_or("").to_string();
          if !id.is_empty() {
            out.push(WebTrack {
              id,
              provider: "spotify".into(),
              title,
              artist: subtitle,
              album: None,
              art: s(node, "/image").or_else(|| node.pointer("/coverArt/sources/0/url").and_then(|v| v.as_str().map(str::to_owned))),
              duration_ms,
              uri,
            });
            return;
          }
        }
      }
      map.values().for_each(|x| spotify_walk_tracks(x, out, seen));
    }
    Value::Array(a) => a.iter().for_each(|x| spotify_walk_tracks(x, out, seen)),
    _ => {}
  }
}

/// All tracks of a public Spotify playlist, with no account — the embed page, then Pathfinder.
#[tauri::command]
pub async fn spotify_embed_import(media: State<'_, Media>, playlist_id: String) -> Result<ImportBundle, String> {
  let body = media.get_text(&format!("https://open.spotify.com/embed/playlist/{playlist_id}"), Some("https://open.spotify.com/")).await?;
  let next_data = Regex::new(r#"<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)</script>"#)
    .ok()
    .and_then(|re| re.captures(&body))
    .and_then(|c| c.get(1))
    .map(|m| m.as_str().to_string())
    .ok_or("could not read that Spotify playlist (it's probably private)")?;
  let data: Value = serde_json::from_str(&next_data).map_err(|_| "could not read that Spotify playlist".to_string())?;
  let page_props = data.pointer("/props/pageProps").cloned().unwrap_or(Value::Null);
  if page_props.pointer("/status").and_then(Value::as_u64) == Some(404) {
    return Err("playlist not found".into());
  }
  let entity = page_props.pointer("/state/data/entity").cloned().unwrap_or(Value::Null);
  let name = entity
    .get("name")
    .and_then(Value::as_str)
    .or_else(|| page_props.get("title").and_then(Value::as_str))
    .unwrap_or("Spotify Playlist")
    .to_string();
  let cover = entity
    .pointer("/images/0/url")
    .or_else(|| entity.pointer("/coverArt/sources/0/url"))
    .and_then(Value::as_str)
    .map(str::to_owned);

  let mut tracks: Vec<WebTrack> = vec![];
  if let Some(token) = page_props.pointer("/state/settings/session/accessToken").and_then(Value::as_str) {
    if let Ok((full, _)) = spotify_full_playlist(&media, token, &playlist_id).await {
      if !full.is_empty() {
        tracks = full;
      }
    }
  }
  if tracks.is_empty() {
    tracks = spotify_tracklist_to_tracks(&entity);
  }
  if tracks.is_empty() {
    let mut seen = std::collections::HashSet::new();
    spotify_walk_tracks(&data, &mut tracks, &mut seen);
    tracks.truncate(100);
  }
  if tracks.is_empty() {
    return Err("no tracks found in that Spotify playlist (it may be private)".into());
  }
  Ok(ImportBundle {
    name,
    cover,
    tracks,
  })
}

fn apple_art_ok(u: &str) -> String {
  u.replace("{w}x{h}bb.{f}", "600x600bb.jpg").replace("{w}x{h}", "600x600")
}

fn apple_walk_tracks(
  node: &Value,
  tracks: &mut Vec<WebTrack>,
  seen: &mut std::collections::HashSet<String>,
  pl_title: &mut String,
  pl_cover: &mut String,
  total: &mut u64,
) {
  match node {
    Value::Object(map) => {
      let kind = node.pointer("/contentDescriptor/kind");
      let node_type = node.get("type").and_then(Value::as_str);
      if pl_title.is_empty() {
        if kind == Some(&json!("playlist")) || node_type == Some("playlists") || node_type == Some("playlist") {
          *pl_title = s(node, "/title")
            .or_else(|| s(node, "/name"))
            .or_else(|| node.pointer("/attributes/name").and_then(|v| v.as_str().map(str::to_owned)))
            .unwrap_or_default();
          *pl_cover = node
            .pointer("/artwork/dictionary/url")
            .or_else(|| node.pointer("/artwork/url"))
            .and_then(Value::as_str)
            .map(|u| apple_art_ok(u))
            .unwrap_or_default();
        } else if node.get("@type").and_then(Value::as_str) == Some("MusicPlaylist") {
          *pl_title = s(node, "/name").unwrap_or_default();
        }
      }
      if *total == 0 {
        if let Some(n) = node.get("trackCount").and_then(Value::as_u64) {
          *total = n;
        }
      }
      let title = match s(node, "/title") {
        Some(t) if !t.trim().is_empty() => Some(t),
        _ => match s(node, "/name") {
          Some(n) if node_type == Some("songs") || node_type == Some("song") || node_type == Some("library-songs") || node.get("@type").and_then(Value::as_str) == Some("MusicRecording") => Some(n),
          _ => None,
        },
      };
      let artist = s(node, "/artistName")
        .or_else(|| s(node, "/artist"))
        .or_else(|| node.pointer("/byArtist/name").and_then(|v| v.as_str().map(str::to_owned)))
        .unwrap_or_default();
      let dur_raw = node
        .pointer("/durationInMillis")
        .or_else(|| node.pointer("/duration"))
        .or_else(|| node.pointer("/duration_ms"))
        .cloned();
      let duration_ms: u64 = match &dur_raw {
        Some(Value::Number(n)) => {
          let d = n.as_u64().unwrap_or(0);
          if d > 1000 { d } else { d * 1000 }
        }
        Some(Value::String(iso)) if iso.starts_with("PT") => {
          let m = iso.trim_start_matches("PT");
          let mins: u64 = m.split('M').next().unwrap_or("0").parse().unwrap_or(0);
          let secs_str = m.split('M').nth(1).unwrap_or("0").trim_end_matches('S');
          let secs: u64 = secs_str.parse().unwrap_or(0);
          (mins * 60 + secs) * 1000
        }
        _ => 0,
      };
      let is_song = kind == Some(&json!("song"))
        || kind == Some(&json!("music-video"))
        || node_type == Some("songs")
        || node_type == Some("song")
        || node_type == Some("library-songs")
        || node.get("@type").and_then(Value::as_str) == Some("MusicRecording")
        || duration_ms > 0
        || node.get("audioTraits").is_some();
      if let Some(title) = title {
        if is_song && !artist.is_empty() {
          let key = format!("{}__{}", title.to_lowercase(), artist.to_lowercase());
          if seen.insert(key) {
            let id = match node.get("id") {
              Some(Value::String(x)) => x.clone(),
              Some(Value::Number(n)) => n.to_string(),
              Some(Value::Bool(_)) => format!("apple-{}", tracks.len()),
              _ => format!("apple-{}", tracks.len()),
            };
            let art = node
              .pointer("/artwork/dictionary/url")
              .or_else(|| node.pointer("/artwork/url"))
              .and_then(Value::as_str)
              .map(|u| apple_art_ok(u));
            tracks.push(WebTrack {
              id: id.clone(),
              provider: "apple".into(),
              title: title.trim().to_string(),
              artist: artist.trim().to_string(),
              album: None,
              art,
              duration_ms,
              uri: id,
            });
            return;
          }
        }
      }
      map.values().for_each(|x| apple_walk_tracks(x, tracks, seen, pl_title, pl_cover, total));
    }
    Value::Array(a) => a.iter().for_each(|x| apple_walk_tracks(x, tracks, seen, pl_title, pl_cover, total)),
    _ => {}
  }
}

/// All tracks of a public Apple Music playlist or album, with no developer token.
#[tauri::command]
pub async fn apple_page_import(media: State<'_, Media>, url: String) -> Result<ImportBundle, String> {
  let album_id = Regex::new(r"music\.apple\.com/(?:[a-z]{2}/)?album/(?:[^/]+/)?(\d+)",)
    .ok()
    .and_then(|re| re.captures(&url))
    .and_then(|c| c.get(1))
    .map(|m| m.as_str().to_string());
  if let Some(id) = album_id {
    let data: Value = media
      .http
      .get(format!("https://itunes.apple.com/lookup?id={id}&entity=song"))
      .send()
      .await
      .map_err(e2s)?
      .error_for_status()
      .map_err(e2s)?
      .json()
      .await
      .map_err(e2s)?;
    let results: Vec<Value> = data.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    let album = results
      .iter()
      .find(|r| r.get("wrapperType").and_then(Value::as_str) == Some("collection"))
      .cloned()
      .unwrap_or(Value::Null);
    let cover = album
      .get("artworkUrl100")
      .and_then(Value::as_str)
      .map(|u| u.replace("100x100", "600x600"));
    let tracks: Vec<WebTrack> = results
      .iter()
      .filter(|r| r.get("wrapperType").and_then(Value::as_str) == Some("track"))
      .map(|item| {
        let id = item.get("trackId").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_else(|| item.get("trackId").and_then(Value::as_str).unwrap_or("").to_string());
        WebTrack {
          id: id.clone(),
          provider: "apple".into(),
          title: item.get("trackName").and_then(Value::as_str).unwrap_or("").to_string(),
          artist: item.get("artistName").and_then(Value::as_str).unwrap_or("").to_string(),
          album: None,
          art: item.get("artworkUrl100").and_then(Value::as_str).map(|u| u.replace("100x100", "600x600")).or_else(|| cover.clone()),
          duration_ms: item.get("trackTimeMillis").and_then(Value::as_u64).unwrap_or(0),
          uri: id,
        }
      })
      .filter(|t| !t.title.is_empty())
      .collect();
    if tracks.is_empty() {
      return Err("no tracks found in that album".into());
    }
    return Ok(ImportBundle {
      name: album.get("collectionName").and_then(Value::as_str).unwrap_or("Album").to_string(),
      cover,
      tracks,
    });
  }

  let body = media.get_text(&url, None).await?;
  let script = Regex::new(r#"<script\s+type="application/json"\s+id="serialized-server-data"[^>]*>([\s\S]*?)</script>"#)
    .ok()
    .and_then(|re| re.captures(&body))
    .and_then(|c| c.get(1))
    .map(|m| m.as_str().to_string())
    .or_else(|| {
      Regex::new(r#"<script\s+id="schema:music-playlist"\s+type="application/ld\+json"[^>]*>([\s\S]*?)</script>"#)
        .ok()
        .and_then(|re| re.captures(&body))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
    })
    .ok_or("could not read that playlist (it's probably private)")?;
  let data: Value = serde_json::from_str(&script).unwrap_or(Value::Null);
  if data.is_null() {
    return Err("could not read that playlist".into());
  }
  let mut tracks: Vec<WebTrack> = vec![];
  let mut seen = std::collections::HashSet::new();
  let mut title = String::new();
  let mut cover = String::new();
  let mut total: u64 = 0;
  apple_walk_tracks(&data, &mut tracks, &mut seen, &mut title, &mut cover, &mut total);
  if title.is_empty() {
    if let Some(og) = Regex::new(r#"<meta\s+property="og:title"\s+content="([^"]*)""#)
      .ok()
      .and_then(|re| re.captures(&body))
      .and_then(|c| c.get(1))
    {
      title = og.as_str().replace("on Apple Music", "").trim().to_string();
    }
  }
  if tracks.is_empty() {
    return Err("no tracks found in that playlist (it may be private)".into());
  }
  Ok(ImportBundle {
    name: if title.is_empty() { "Apple Music Playlist".to_string() } else { title },
    cover: if cover.is_empty() { None } else { Some(cover) },
    tracks,
  })
}

/// All tracks of a public YouTube / YouTube Music playlist URL (full, no 100 cap).
#[tauri::command]
pub async fn yt_playlist_tracks(media: State<'_, Media>, url: String) -> Result<Vec<WebTrack>, String> {
  let playlist_id = parse_youtube_playlist_id(&url).ok_or("not a YouTube playlist URL")?;
  media.playlist_page(&playlist_id).await
}

fn parse_youtube_playlist_id(url: &str) -> Option<String> {
  for seg in ["list=", "playlist?list="] {
    if let Some(i) = url.find(seg) {
      let rest = &url[i + seg.len()..];
      let end = rest.find(|c: char| c == '&' || c == '#' || c == ' ' || c == '"' || c == '\'').unwrap_or(rest.len());
      let id = rest[..end].trim();
      if !id.is_empty() && id.len() >= 6 { return Some(id.to_string()); }
    }
  }
  if let Some(i) = url.rfind("/playlist/") {
    let rest = &url[i + "/playlist/".len()..];
    let end = rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_').unwrap_or(rest.len());
    let id = rest[..end].trim();
    if !id.is_empty() && id.len() >= 6 { return Some(id.to_string()); }
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;
  use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

  #[test]
  fn clock() {
    assert_eq!((clock_ms("4:09"), clock_ms("1:02:03"), clock_ms("x")), (249_000, 3_723_000, 0));
  }

  #[test]
  fn youtube_search_skips_live_and_junk() {
    let v = json!({"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[
      {"itemSectionRenderer":{"contents":[
        {"videoRenderer":{"videoId":"abc","title":{"runs":[{"text":"Song"}]},"ownerText":{"runs":[{"text":"Artist - Topic"}]},"lengthText":{"simpleText":"3:30"}}},
        {"videoRenderer":{"videoId":"live","title":{"runs":[{"text":"Live"}]}}},
        {"shelfRenderer":{}}
      ]}}]}}}}});
    let t = parse_yt_search(&v);
    assert_eq!(t.len(), 1);
    assert_eq!((t[0].artist.as_str(), t[0].duration_ms, t[0].uri.as_str()), ("Artist", 210_000, "https://www.youtube.com/watch?v=abc"));
  }

  #[test]
  fn music_search_gets_artist_album_and_square_art() {
    let run = |t: &str| json!({"text": t});
    let v = json!({"contents":{"tabbedSearchResultsRenderer":{"tabs":[{"tabRenderer":{"content":{"sectionListRenderer":{"contents":[{"musicShelfRenderer":{"contents":[
      {"musicResponsiveListItemRenderer":{
        "playlistItemData":{"videoId":"r7Rn4ryE_w8"},
        "thumbnail":{"musicThumbnailRenderer":{"thumbnail":{"thumbnails":[
          {"url":"https://yt3.googleusercontent.com/abc=w60-h60-l90-rj"},{"url":"https://yt3.googleusercontent.com/abc=w120-h120-l90-rj"}]}}},
        "flexColumns":[
          {"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[run("Sunflower")]}}},
          {"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[run("Post Malone"), run(" & "), run("Swae Lee"), run(" • "), run("Spider-Verse"), run(" • "), run("2:39")]}}}]}}
    ]}}]}}}}]}}});
    let t = parse_ytm_search(&v);
    assert_eq!(t.len(), 1);
    assert_eq!((t[0].artist.as_str(), t[0].album.as_deref(), t[0].duration_ms), ("Post Malone & Swae Lee", Some("Spider-Verse"), 159_000));
    assert_eq!(t[0].art.as_deref(), Some("https://yt3.googleusercontent.com/abc=w400-h400-l90-rj"));
  }

  #[test]
  fn radio_uses_square_art() {
    let v = json!({"contents":{"singleColumnMusicWatchNextResultsRenderer":{"tabbedRenderer":{"watchNextTabbedResultsRenderer":{"tabs":[{"tabRenderer":{"content":{"musicQueueRenderer":{"content":{"playlistPanelRenderer":{"contents":[
      {"playlistPanelVideoRenderer":{"videoId":"id1","title":{"runs":[{"text":"T"}]},"longBylineText":{"runs":[{"text":"Daft Punk"}]},"lengthText":{"runs":[{"text":"4:02"}]},"thumbnail":{"thumbnails":[{"url":"small"},{"url":"square"}]}}}
    ]}}}}}}]}}}}});
    let t = parse_radio(&v);
    assert_eq!((t[0].art.as_deref(), t[0].artist.as_str()), (Some("square"), "Daft Punk")); // non-googleusercontent urls are left alone
  }

  #[test]
  fn soundcloud_prefers_progressive_then_hls_aac() {
    let hls = json!([{"url":"u-mpeg","format":{"protocol":"hls","mime_type":"audio/mpeg"}},{"url":"u-aac","format":{"protocol":"hls","mime_type":"audio/mp4; codecs=\"mp4a.40.2\""}}]);
    assert_eq!(pick_transcoding(hls.as_array().unwrap()), Some(("hls", "u-aac".into())));
    let both = json!([{"url":"u-hls","format":{"protocol":"hls","mime_type":"audio/mp4"}},{"url":"u-prog","format":{"protocol":"progressive","mime_type":"audio/mpeg"}}]);
    assert_eq!(pick_transcoding(both.as_array().unwrap()), Some(("progressive", "u-prog".into())));
    let v = json!({"collection":[{"id":7,"title":"X","track_authorization":"AUTH","duration":1000,"user":{"username":"U"},"artwork_url":"a-large.jpg","media":{"transcodings":both}}]});
    let t = parse_sc(&v);
    assert_eq!((t[0].uri.as_str(), t[0].art.as_deref()), ("sc|progressive|AUTH|u-prog", Some("a-t300x300.jpg")));
  }

  #[test]
  fn ytdlp_fallback_lines_parse() {
    let t = parse_entries("{\"id\":\"dQw4w9WgXcQ\",\"title\":\"T\",\"channel\":\"C\",\"duration\":213.0}\nnot json", "youtube");
    assert_eq!((t.len(), t[0].duration_ms), (1, 213_000));
  }

  /// Live check (network): installs yt-dlp into a temp dir with checksum verification, then resolves a real stream.
  /// Run with: cargo test live -- --ignored --nocapture
  #[tokio::test]
  #[ignore]
  async fn live_install_and_resolve() {
    let dir = std::env::temp_dir().join("vinyl-live-test");
    let dest = dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
    let http = reqwest::Client::builder().user_agent(UA).build().unwrap();
    download_ytdlp(&http, &dest).await.expect("download + checksum");
    assert!(runs(&dest), "installed yt-dlp does not run");
    println!("version ok: {}", { let mut c = cmd(&dest); c.arg("--version"); run(c).unwrap() });
    match ytdlp_stream(&dest, "https://www.youtube.com/watch?v=5NV6Rdv1a3I", &None, "bestaudio/best", None) {
      Ok(s) => println!("STREAM OK: {}...", &s.url[..s.url.len().min(80)]),
      Err(e) => println!("STREAM FAILED: {e}"),
    }
    let m = Media::new();
    let sc = m.sc_json("https://api-v2.soundcloud.com/search/tracks", &[("q", "daft punk"), ("limit", "5")]).await.expect("sc search");
    let t = parse_sc(&sc);
    println!("soundcloud results: {}", t.len());
    let st = m.sc_resolve(&t[0].uri).await.expect("sc resolve");
    println!("SC STREAM OK hls={} {}...", st.hls, &st.url[..st.url.len().min(60)]);
    let yt = m.yt_search("daft punk get lucky").await.expect("yt search");
    println!("youtube results: {}", yt.len());
    let radio = m.post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false", json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}},"videoId":"5NV6Rdv1a3I","playlistId":"RDAMVM5NV6Rdv1a3I","isAudioOnly":true})).await.expect("radio");
    println!("radio tracks: {}", parse_radio(&radio).len());
    // the equalizer path: a real CDN stream through the local proxy, with a Range request and a foreign Origin
    let prog = parse_sc(&m.sc_json("https://api-v2.soundcloud.com/search/tracks", &[("q", "instant crush daft punk"), ("limit", "10")]).await.unwrap())
      .into_iter()
      .find(|t| t.uri.starts_with("sc|progressive|"))
      .expect("a track with a progressive stream");
    let direct = m.sc_resolve(&prog.uri).await.unwrap().url;
    let proxy = crate::proxy::start(std::env::temp_dir().join("vinyl-live-art")).await;
    let r = reqwest::Client::new().get(proxy.url_for(&direct)).header("Range", "bytes=0-99").header("Origin", "http://tauri.localhost").send().await.unwrap();
    println!("PROXY status={} acao={:?} content-range={:?}", r.status(), r.headers().get("access-control-allow-origin"), r.headers().get("content-range"));
    assert_eq!(r.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()), Some("*"));
    let body = r.bytes().await.unwrap();
    println!("PROXY body bytes={}", body.len());
    assert_eq!(body.len(), 100, "Range request should return exactly 100 bytes");
    let bad = reqwest::Client::new().get(format!("{}x", proxy.url_for(&direct))).send().await.unwrap();
    println!("PROXY tampered url -> {}", bad.status());
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Live check against YouTube (uses the yt-dlp Vi already installed): every link handed out must really answer.
  #[tokio::test]
  #[ignore]
  async fn live_resolved_links_answer() {
    let exe = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.vinyl.player/bin/yt-dlp.exe");
    let m = Media::new();
    for id in ["KvknOXGPzCQ", "ZAMbFuW6HTg", "I37l6C7UB5w", "fUWlgJlxWmQ", "2YV6ryGlWFc", "MzkmcVQTPE0"] {
      for fmt in ["bestaudio/best", "b[protocol=https][height<=720]/18"] {
        let s = m.resolve_yt(exe.clone(), format!("https://www.youtube.com/watch?v={id}"), None, fmt.to_string(), &[Some("web_creator"), None], true).await.unwrap_or_else(|e| panic!("{id} {fmt}: {e}"));
        assert!(m.probe(&s.url).await, "{id} {fmt}: link refused");
        println!("{id} {fmt}: ok");
      }
    }
  }

  /// Live: search brings artists, albums, playlists, videos, profiles and more than one page of songs.
  #[tokio::test]
  #[ignore]
  async fn live_search_everything() {
    let m = Media::new();
    let all = search_all_of(&m, "wifiskeleton".to_string()).await.expect("search_all");
    println!("artists {} albums {} playlists {} videos {} profiles {}", all.artists.len(), all.albums.len(), all.playlists.len(), all.videos.len(), all.profiles.len());
    for c in all.artists.iter().take(3).chain(all.albums.iter().take(2)).chain(all.playlists.iter().take(3)).chain(all.profiles.iter().take(2)) {
      println!("  {} | {} | {} | art {}", c.id, c.title, c.sub, c.art.is_some());
    }
    assert!(!all.artists.is_empty() && !all.playlists.is_empty());
    for v in all.videos.iter().take(3) {
      println!("  video: {} | {} | {:?} | {} ms", v.title, v.artist, v.album, v.duration_ms);
    }
    assert!(all.videos.iter().all(|v| !v.artist.contains("views") && !v.artist.contains(':')), "view count / length leaked into the artist");
    let songs = m.yt_search("wifiskeleton").await.expect("songs");
    println!("songs from YouTube Music: {}", songs.len());
    assert!(songs.len() > 20, "expected a second page of songs, got {}", songs.len());
  }

  /// Live: lyric lines translate one for one.
  #[tokio::test]
  #[ignore]
  async fn live_translate_lyrics() {
    let m = Media::new();
    let lines = vec!["Je ne regrette rien".to_string(), String::new(), "Ni le bien qu'on m'a fait".to_string(), "Ni le mal".to_string()];
    let out = translate_lines_of(&m, lines, "en".into()).await.expect("translate");
    println!("{out:?}");
    assert_eq!(out.len(), 4);
    assert!(out[1].is_empty() && !out[0].is_empty() && !out[2].is_empty() && !out[3].is_empty());
    assert!(translate_lines_of(&m, vec!["x".into()], "en;rm".into()).await.is_err());
  }

  /// The speech API: bytes come back as base64, errors and remote http are refused.
  #[tokio::test]
  async fn dj_speech_returns_audio() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
      loop {
        let (mut sock, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 16384];
        let n = sock.read(&mut buf).await.unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).to_string();
        let ok = req.starts_with("POST /v1/audio/speech") && req.contains("\"voice\":\"nova\"") && req.to_lowercase().contains("authorization: bearer k1");
        let (head, body): (&str, &[u8]) = if ok { ("200 OK", b"ID3fakeaudio") } else { ("401 Unauthorized", br#"{"error":{"message":"bad key"}}"#) };
        let _ = sock.write_all(format!("HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await;
        let _ = sock.write_all(body).await;
      }
    });
    let m = Media::new();
    let base = format!("http://127.0.0.1:{port}/v1");
    let a = dj_speech_of(&m, String::new(), base.clone(), "k1".into(), "tts-1".into(), "nova".into(), "hello there".into()).await.unwrap();
    assert_eq!(a, base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"ID3fakeaudio"));
    assert!(dj_speech_of(&m, String::new(), base.clone(), "bad".into(), "tts-1".into(), "nova".into(), "hi".into()).await.unwrap_err().contains("401"));
    assert!(dj_speech_of(&m, String::new(), "http://example.com/v1".into(), "k".into(), "m".into(), "v".into(), "hi".into()).await.is_err());
    assert!(dj_speech_of(&m, String::new(), base, "k1".into(), "tts-1".into(), "nova".into(), "   ".into()).await.is_err());
  }

  /// A chat API (here a tiny local stand-in) answers in both formats; remote http and bad input are refused.
  #[tokio::test]
  async fn dj_line_talks_to_chat_apis() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
      loop {
        let (mut sock, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 16384];
        let n = sock.read(&mut buf).await.unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).to_string();
        let body = if req.starts_with("POST /v1/messages") && req.to_lowercase().contains("x-api-key: k1") {
          r#"{"content":[{"type":"text","text":"Here comes M83."}]}"#
        } else if req.starts_with("POST /v1/chat/completions") && req.contains("llama") {
          r#"{"choices":[{"message":{"content":"\"Up next, M83.\""}}]}"#
        } else {
          r#"{"error":{"message":"nope"}}"#
        };
        let code = if body.contains("error") { "401 Unauthorized" } else { "200 OK" };
        let _ = sock.write_all(format!("HTTP/1.1 {code}
Content-Type: application/json
Content-Length: {}
Connection: close

{body}", body.len()).as_bytes()).await;
      }
    });
    let m = Media::new();
    let base = format!("http://127.0.0.1:{port}");
    let a = dj_line_of(&m, "anthropic".into(), base.clone(), "k1".into(), "claude-x".into(), "sys".into(), "facts".into()).await.unwrap();
    assert_eq!(a, "Here comes M83.");
    let o = dj_line_of(&m, "openai".into(), format!("{base}/v1"), "".into(), "llama3.2:1b".into(), "sys".into(), "facts".into()).await.unwrap();
    assert_eq!(o, "Up next, M83.");
    let bad_key = dj_line_of(&m, "anthropic".into(), base.clone(), "wrong".into(), "claude-x".into(), "sys".into(), "facts".into()).await;
    assert!(bad_key.unwrap_err().contains("401"));
    assert!(dj_line_of(&m, "openai".into(), "http://example.com/v1".into(), "k".into(), "m".into(), "s".into(), "u".into()).await.is_err());
    assert!(dj_line_of(&m, "openai".into(), "file:///etc/passwd".into(), "k".into(), "m".into(), "s".into(), "u".into()).await.is_err());
  }

  /// Live: pictures are fetched once through the proxy and then come from the cache folder.
  #[tokio::test]
  #[ignore]
  async fn live_image_cache() {
    let base = std::env::temp_dir().join(format!("vi-img-{}", std::process::id()));
    std::fs::create_dir_all(base.join("art")).unwrap();
    let p = crate::proxy::start(base.join("art")).await;
    let c = reqwest::Client::new();
    let img = "https://i.ytimg.com/vi/KvknOXGPzCQ/mqdefault.jpg";
    let url = format!("http://127.0.0.1:{}/img/{}?u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode(img));
    let r = c.get(&url).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 200);
    assert_eq!(r.headers()["content-type"], "image/jpeg");
    let first = r.bytes().await.unwrap();
    let files: Vec<_> = std::fs::read_dir(base.join("art")).unwrap().flatten().collect();
    println!("downloaded {} bytes, cache files: {}", first.len(), files.len());
    assert_eq!(files.len(), 1);
    let again = c.get(&url).send().await.unwrap().bytes().await.unwrap();
    assert_eq!(first, again);
    // a host that is not an image CDN, and a wrong token, are refused
    let bad = format!("http://127.0.0.1:{}/img/{}?u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode("https://example.com/a.jpg"));
    assert_eq!(c.get(&bad).send().await.unwrap().status().as_u16(), 403);
    let bad2 = format!("http://127.0.0.1:{}/img/nope?u={}", p.port(), URL_SAFE_NO_PAD.encode(img));
    assert_eq!(c.get(&bad2).send().await.unwrap().status().as_u16(), 403);
    let _ = std::fs::remove_dir_all(&base);
  }

  /// Live: the direct player lookup returns a link the CDN accepts, and says how long it took.
  #[tokio::test]
  #[ignore]
  async fn live_yt_direct_is_fast() {
    let m = Media::new();
    for id in ["5NV6Rdv1a3I", "dQw4w9WgXcQ"] {
      let t0 = std::time::Instant::now();
      let st = m.yt_direct(&format!("https://www.youtube.com/watch?v={id}")).await.unwrap_or_else(|e| panic!("{id}: {e}"));
      println!("YTDIRECT {id}: {} ms, {}", t0.elapsed().as_millis(), &st.url[..60]);
      assert!(!st.hls && m.probe(&st.url).await);
    }
  }

  /// Live: a SoundCloud song (streaming playlist) is saved as a plain .aac, tagged with cover art, read back and decoded by Vi's own player.
  #[tokio::test]
  #[ignore]
  async fn live_download_and_tag() {
    use lofty::file::TaggedFileExt;
    use lofty::tag::Accessor;
    let dir = std::env::temp_dir().join(format!("vi-dl-live-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let m = Media::new();
    let emit = |_: u32| {};
    let cover = m.http.get("https://i.ytimg.com/vi/KvknOXGPzCQ/hqdefault.jpg").send().await.unwrap().bytes().await.unwrap().to_vec();
    // SoundCloud
    let page = m.sc_artist_page("WeallknowToBi").await.expect("profile");
    let st = m.sc_resolve(&page.songs[0].uri).await.expect("sc resolve");
    assert!(st.hls);
    let sc = dir.join("sc.part");
    let ext = download_hls(&m.http, &st.url, &sc, &emit).await.expect("hls download");
    assert_eq!(ext, "aac");
    let sc = { let n = dir.join("sc.aac"); std::fs::rename(&sc, &n).unwrap(); n };
    let ms = crate::dl::tag_file(&sc, "Decompose", "WeallknowToBi", Some("Single"), Some(cover.clone())).expect("tag sc");
    let f = lofty::read_from_path(&sc).expect("read back sc");
    println!("soundcloud: {} bytes, {} ms, title {:?}, pictures {}", std::fs::metadata(&sc).unwrap().len(), ms, f.primary_tag().and_then(|t| t.title().map(|s| s.to_string())), f.primary_tag().map(|t| t.picture_count()).unwrap_or(0));
    // does Vi's own player (rodio / symphonia) understand the stitched, fragmented mp4?
    {
      use rodio::Source;
      let d = rodio::Decoder::new(std::io::BufReader::new(std::fs::File::open(&sc).unwrap()));
      match d {
        Ok(dec) => { let (ch, sr) = (dec.channels(), dec.sample_rate()); let n = dec.take(sr as usize * ch as usize * 5).count(); println!("rodio decodes it: {ch} ch, {sr} Hz, {n} samples in the first 5 s"); assert!(n > sr as usize * ch as usize * 3); }
        Err(e) => println!("rodio can NOT decode the stitched file: {e}"),
      }
    }
    assert_eq!(f.primary_tag().and_then(|t| t.title().map(|s| s.to_string())).as_deref(), Some("Decompose"));
    assert_eq!(f.primary_tag().map(|t| t.picture_count()), Some(1));
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// A plain file is fetched in range pieces and put back together exactly; the type decides the extension.
  #[tokio::test]
  async fn plain_download_follows_ranges() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let data: Vec<u8> = (0..(CHUNK as usize * 2 + 12345)).map(|i| (i % 251) as u8).collect();
    let d2 = data.clone();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
      loop {
        let (mut sock, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 4096];
        let n = sock.read(&mut buf).await.unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).to_string();
        let range = req.lines().find_map(|l| l.to_lowercase().strip_prefix("range: bytes=").map(str::to_owned)).unwrap_or_default();
        let (a, b) = range.split_once('-').map(|(a, b)| (a.parse::<usize>().unwrap_or(0), b.parse::<usize>().unwrap_or(d2.len() - 1))).unwrap_or((0, d2.len() - 1));
        let b = b.min(d2.len() - 1);
        let body = &d2[a..=b];
        let _ = sock.write_all(format!("HTTP/1.1 206 Partial Content\r\nContent-Type: audio/mp4\r\nContent-Range: bytes {a}-{b}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", d2.len(), body.len()).as_bytes()).await;
        let _ = sock.write_all(body).await;
      }
    });
    let dest = std::env::temp_dir().join(format!("vi-plain-{}.part", std::process::id()));
    let ticks = std::sync::Mutex::new(vec![]);
    let emit = |p: u32| ticks.lock().unwrap().push(p);
    let ext = download_plain(&reqwest::Client::new(), &format!("http://127.0.0.1:{port}/a"), &dest, &emit).await.unwrap();
    assert_eq!(ext, "m4a");
    assert_eq!(std::fs::read(&dest).unwrap(), data);
    assert!(ticks.lock().unwrap().len() >= 2);
    let _ = std::fs::remove_file(&dest);
  }

  /// Live: pasted SoundCloud and YouTube links turn into what they point at.
  #[tokio::test]
  #[ignore]
  async fn live_pasted_links() {
    let m = Media::new();
    let t = resolve_link_of(&m, "https://soundcloud.com/keepbleedingg/halloween-town").await.expect("soundcloud track");
    println!("sc track: {} - {:?}", t.title, t.tracks.first().map(|x| x.artist.clone()));
    assert_eq!(t.kind, "track");
    assert_eq!(t.tracks.len(), 1);
    let u = resolve_link_of(&m, "https://soundcloud.com/keepbleedingg").await.expect("soundcloud user");
    println!("sc user: {:?}", u.name);
    assert_eq!(u.kind, "artist");
    let y = resolve_link_of(&m, "https://www.youtube.com/watch?v=KvknOXGPzCQ").await.expect("youtube");
    println!("yt: {} - {}", y.title, y.tracks[0].artist);
    assert_eq!(y.kind, "track");
    let y2 = resolve_link_of(&m, "https://youtu.be/KvknOXGPzCQ?si=abc").await.expect("youtu.be");
    assert_eq!(y2.tracks[0].id, "KvknOXGPzCQ");
    assert!(resolve_link_of(&m, "https://example.com/x").await.is_err());
  }

  /// Live: a SoundCloud song resolves to a link that answers.
  #[tokio::test]
  #[ignore]
  async fn live_soundcloud_plays() {
    let m = Media::new();
    let v = m.sc_json("https://api-v2.soundcloud.com/search/tracks", &[("q", "A Platonic Thing Trash-Dice"), ("limit", "5")]).await.expect("search");
    let ts = parse_sc(&v);
    assert!(!ts.is_empty(), "no search results");
    for t in ts.iter().take(3) {
      let r = m.sc_resolve(&t.uri).await;
      match r {
        Ok(st) => println!("{} - {}: hls={} url={} ok={}", t.title, t.artist, st.hls, &st.url[..st.url.len().min(80)], m.probe(&st.url).await),
        Err(e) => println!("{} - {}: RESOLVE ERROR {e}", t.title, t.artist),
      }
    }
  }

  /// Live check of the song cache: download a real song, find it again, serve it through the proxy (whole and Range).
  #[tokio::test]
  #[ignore]
  async fn live_song_cache_roundtrip() {
    let exe = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.vinyl.player/bin/yt-dlp.exe");
    let base = std::env::temp_dir().join(format!("vi-songcache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("art")).unwrap();
    let audio = base.join("audio");
    let m = Media::new();
    let uri = "https://www.youtube.com/watch?v=KvknOXGPzCQ";
    let s = m.resolve_yt(exe, uri.to_string(), None, "bestaudio/best".to_string(), &[Some("web_creator"), None], true).await.unwrap();
    assert!(crate::audiocache::find(&audio, uri).is_none());
    crate::audiocache::store(m.http.clone(), s.url.clone(), audio.clone(), uri.to_string()).await;
    let name = crate::audiocache::find(&audio, uri).expect("song was not cached");
    let file = std::fs::read(audio.join(&name)).unwrap();
    println!("cached {name}: {} bytes", file.len());
    let p = crate::proxy::start(base.join("art")).await;
    let url = format!("http://127.0.0.1:{}/aud/{}/{}", p.port(), p.token(), name);
    let c = reqwest::Client::new();
    let whole = c.get(&url).send().await.unwrap();
    assert_eq!(whole.status().as_u16(), 200);
    assert_eq!(whole.bytes().await.unwrap().len(), file.len());
    let part = c.get(&url).header("Range", "bytes=100-199").send().await.unwrap();
    assert_eq!(part.status().as_u16(), 206);
    assert_eq!(part.headers()["content-range"], format!("bytes 100-199/{}", file.len()));
    assert_eq!(part.bytes().await.unwrap().as_ref(), &file[100..200]);
    let tail = c.get(&url).header("Range", "bytes=50-").send().await.unwrap();
    assert_eq!(tail.bytes().await.unwrap().as_ref(), &file[50..]);
    let bad = c.get(format!("http://127.0.0.1:{}/aud/WRONG/{}", p.port(), name)).send().await.unwrap();
    assert_eq!(bad.status().as_u16(), 403);
    let esc = c.get(format!("http://127.0.0.1:{}/aud/{}/..%5C..%5Cx.webm", p.port(), p.token())).send().await.unwrap();
    assert_eq!(esc.status().as_u16(), 403);
    println!("proxy served whole, range, tail; refused bad token and path escape");
    assert!(crate::audiocache::clear(&audio) > 0);
    let _ = std::fs::remove_dir_all(&base);
  }

  /// Live check of HD video: a 1080p streaming playlist resolves, goes through the proxy rewritten, and its segments download.
  #[tokio::test]
  #[ignore]
  async fn live_hd_playlist_through_proxy() {
    let exe = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.vinyl.player/bin/yt-dlp.exe");
    let base = std::env::temp_dir().join(format!("vi-hd-{}", std::process::id()));
    std::fs::create_dir_all(base.join("art")).unwrap();
    let m = Media::new();
    for h in [720u32, 1080] {
      let fmt = format!("b[protocol=m3u8_native][height<={h}]/b[protocol=m3u8][height<={h}]");
      let s = m.resolve_yt(exe.clone(), "https://www.youtube.com/watch?v=KvknOXGPzCQ".to_string(), None, fmt, &[Some("web_safari")], true).await.unwrap();
      assert!(s.hls, "{h}p: expected a streaming playlist, got {}", &s.url[..60.min(s.url.len())]);
      let p = crate::proxy::start(base.join("art")).await;
      let c = reqwest::Client::new();
      let mut url = format!("http://127.0.0.1:{}/p?t={}&u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode(&s.url));
      let mut levels = 0;
      loop {
        // freshly issued YouTube links answer 403 for the first ~10 s (hls.js retries; the test does too)
        let mut r = c.get(&url).send().await.unwrap();
        for _ in 0..12 {
          if r.status().as_u16() != 403 { break; }
          tokio::time::sleep(Duration::from_secs(2)).await;
          r = c.get(&url).send().await.unwrap();
        }
        assert_eq!(r.status().as_u16(), 200, "{h}p level {levels}");
        let ct = r.headers().get("content-type").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
        let body = r.bytes().await.unwrap();
        if body.starts_with(b"#EXTM3U") {
          let text = String::from_utf8_lossy(&body).to_string();
          let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty() && !l.starts_with('#')).collect();
          assert!(!lines.is_empty() && lines.iter().all(|l| l.starts_with(&format!("http://127.0.0.1:{}/p?t=", p.port()))), "{h}p: playlist not rewritten");
          println!("{h}p level {levels}: playlist with {} entries ({ct})", lines.len());
          url = lines[0].to_string();
          levels += 1;
          assert!(levels < 4);
        } else {
          println!("{h}p: first segment through proxy: {} bytes", body.len());
          assert!(body.len() > 1000);
          break;
        }
      }
    }
    let _ = std::fs::remove_dir_all(&base);
  }

  /// Debug helper: keeps a proxy serving a real SoundCloud stream for 4 minutes and prints its address.
  #[tokio::test]
  #[ignore]
  async fn live_serve_for_browser() {
    let base = std::env::temp_dir().join("vi-serve-browser");
    std::fs::create_dir_all(base.join("art")).unwrap();
    let m = Media::new();
    let page = m.sc_artist_page("WeallknowToBi").await.expect("profile");
    let st = m.sc_resolve(&page.songs[0].uri).await.expect("resolve");
    let p = crate::proxy::start(base.join("art")).await;
    println!("SERVING http://127.0.0.1:{}/p?t={}&u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode(&st.url));
    tokio::time::sleep(Duration::from_secs(240)).await;
  }

  /// Live: every track of a SoundCloud profile resolves, and its stream (playlist or file) answers through the proxy.
  #[tokio::test]
  #[ignore]
  async fn live_soundcloud_profile_tracks_play() {
    let base = std::env::temp_dir().join(format!("vi-scp-{}", std::process::id()));
    std::fs::create_dir_all(base.join("art")).unwrap();
    let m = Media::new();
    let page = m.sc_artist_page("WeallknowToBi").await.expect("profile");
    let p = crate::proxy::start(base.join("art")).await;
    let c = reqwest::Client::new();
    let mut bad = 0;
    for t in page.songs.iter().take(12) {
      let r = m.sc_resolve(&t.uri).await;
      let Ok(st) = r else { println!("{}: RESOLVE ERROR {:?}", t.title, r.err()); bad += 1; continue };
      let url = format!("http://127.0.0.1:{}/p?t={}&u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode(&st.url));
      let resp = c.get(&url).header("Range", "bytes=0-1023").send().await.unwrap();
      let status = resp.status().as_u16();
      let ct = resp.headers().get("content-type").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
      let n = resp.bytes().await.map(|b| b.len()).unwrap_or(0);
      println!("{} | hls={} | proxy {} {} {} bytes", t.title, st.hls, status, ct, n);
      if status >= 400 || n == 0 { bad += 1; }
    }
    let _ = std::fs::remove_dir_all(&base);
    assert_eq!(bad, 0, "{bad} tracks failed");
  }

  /// Live: the SoundCloud HLS playlist and its first segment come through the local proxy.
  #[tokio::test]
  #[ignore]
  async fn live_soundcloud_through_proxy() {
    let base = std::env::temp_dir().join(format!("vi-sc-{}", std::process::id()));
    std::fs::create_dir_all(base.join("art")).unwrap();
    let m = Media::new();
    let v = m.sc_json("https://api-v2.soundcloud.com/search/tracks", &[("q", "A Platonic Thing Trash-Dice"), ("limit", "3")]).await.unwrap();
    let t = parse_sc(&v).into_iter().next().expect("track");
    let s = m.sc_resolve(&t.uri).await.expect("resolve");
    let p = crate::proxy::start(base.join("art")).await;
    let c = reqwest::Client::new();
    let mut url = format!("http://127.0.0.1:{}/p?t={}&u={}", p.port(), p.token(), URL_SAFE_NO_PAD.encode(&s.url));
    for level in 0..4 {
      let r = c.get(&url).send().await.unwrap();
      let status = r.status().as_u16();
      let ct = r.headers().get("content-type").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
      let body = r.bytes().await.unwrap();
      println!("level {level}: status {status} type {ct} {} bytes", body.len());
      assert_eq!(status, 200, "level {level}");
      if body.starts_with(b"#EXTM3U") {
        let text = String::from_utf8_lossy(&body).to_string();
        let first = text.lines().find(|l| !l.is_empty() && !l.starts_with('#')).expect("entry").to_string();
        println!("  first entry: {}", &first[..first.len().min(100)]);
        url = first;
      } else {
        assert!(body.len() > 1000);
        break;
      }
    }
    let _ = std::fs::remove_dir_all(&base);
  }

  /// Live check of the saved sign-in: copy the Firefox login into a cookie file, then resolve songs using only that file.
  #[tokio::test]
  #[ignore]
  async fn live_signin_file_resolves() {
    let exe = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("app.vinyl.player/bin/yt-dlp.exe");
    let jar = std::env::temp_dir().join(format!("vi-yt-cookies-{}.txt", std::process::id()));
    let _ = std::fs::remove_file(&jar);
    let mut c = cmd(&exe);
    c.args(crate::ytlogin::export_args("firefox", &jar));
    let _ = c.output();
    let text = std::fs::read_to_string(&jar).unwrap_or_default();
    assert!(crate::ytlogin::has_login(&text), "no Google login found in Firefox");
    crate::ytlogin::set_jar(jar.clone());
    assert!(crate::ytlogin::jar().is_some());
    let m = Media::new();
    for id in ["MzkmcVQTPE0", "KvknOXGPzCQ"] {
      let s = m.resolve_yt(exe.clone(), format!("https://www.youtube.com/watch?v={id}"), None, "bestaudio/best".to_string(), &[Some("web_creator"), None], true).await.unwrap();
      assert!(m.probe_wait(&s.url).await, "{id}: link refused");
      println!("{id}: resolved with the saved sign-in only");
    }
    // temp copies are cleaned up
    let leftovers = std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&format!("vi-yt-cookies-{}", std::process::id())) && e.file_name().to_string_lossy().ends_with(".tmp")).count();
    assert_eq!(leftovers, 0, "temporary cookie copies were left behind");
    let _ = std::fs::remove_file(&jar);
  }

  fn hit(id: &str, title: &str, artist: &str, secs: u64, kind: &str) -> VideoHit {
    VideoHit { id: id.into(), title: title.into(), artist: artist.into(), duration_ms: secs * 1000, kind: format!("MUSIC_VIDEO_TYPE_{kind}") }
  }

  #[test]
  fn picks_the_official_music_video_not_look_alikes() {
    // rows YouTube Music returned for "Foster The People Pumped Up Kicks" (the song is 3:59)
    let hits = vec![
      hit("SDTZ7iX4vTQ", "Pumped Up Kicks", "Foster The People", 256, "OMV"),
      hit("siIep9LHtNM", "Foster the People - Pumped Up Kicks on Craig Ferguson 2011.07.15", "Arnorrian", 250, "UGC"),
      hit("uLwUlJsoiBs", "Foster The People - Pumped Up Kicks (SUPER-Hi Unofficial Remix)", "SUPER-Hi", 219, "OMV"),
      hit("laaaWMv7ZKo", "Foster the people - Pumped up Kicks (Live Acoustic)", "goodtele1111", 181, "UGC"),
      hit("P5bLOwpSYVs", "Foster The People - Pumped Up Kicks (Karaoke Version)", "King Of Karaoke", 268, "UGC"),
    ];
    assert_eq!(pick_music_video("Pumped Up Kicks", "Foster The People", 239_000, &hits).as_deref(), Some("SDTZ7iX4vTQ"));
    // a remix flagged as an official video is still refused; a different artist is refused; a far-off length is refused
    assert_eq!(pick_music_video("Pumped Up Kicks", "Foster The People", 239_000, &hits[2..3]), None);
    assert_eq!(pick_music_video("Pumped Up Kicks", "Someone Else", 239_000, &hits[..1]), None);
    assert_eq!(pick_music_video("Pumped Up Kicks", "Foster The People", 120_000, &hits[..1]), None);
    // the art-track (audio only) flavour never counts
    assert_eq!(pick_music_video("Song", "Band", 100_000, &[hit("x", "Song", "Band", 100, "ATV")]), None);
    // an upload that calls itself official still works when YouTube didn't flag it
    assert_eq!(pick_music_video("Song", "Band", 100_000, &[hit("y", "Band - Song (Official Video)", "Band", 101, "UGC")]).as_deref(), Some("y"));
    // feat. / punctuation in the title are ignored
    assert_eq!(pick_music_video("Hagalo (feat. Pty Audio)", "Koddy G", 157_000, &[hit("z", "Hagalo", "Koddy G", 158, "OMV")]).as_deref(), Some("z"));
  }

  /// Live: an album opens by name, and a SoundCloud-only uploader gets a picture.
  #[tokio::test]
  #[ignore]
  async fn live_open_album_and_sc_avatar() {
    let m = Media::new();
    let found = m.ytm_post("search", json!({"query": "PISTØLWHíPPIN' mangodxwns", "params": "EgWKAQIYAWoMEA4QChADEAQQCRAF"})).await.expect("search");
    let id = rows_of(&found).into_iter().filter_map(|r| s(r, "/navigationEndpoint/browseEndpoint/browseId")).find(|i| i.starts_with("MPRE")).expect("album id");
    let ts = m.album_page(&id).await.expect("album");
    println!("album {id}: {} songs", ts.len());
    assert!(!ts.is_empty());
    let u = m.sc_json("https://api-v2.soundcloud.com/search/users", &[("q", "WeallknowToBi"), ("limit", "6")]).await.expect("users");
    let names: Vec<String> = u.get("collection").and_then(Value::as_array).into_iter().flatten().filter_map(|x| s(x, "/username")).collect();
    println!("users: {names:?}");
  }

  /// Live: a SoundCloud uploader gets a full profile and their playlists open.
  #[tokio::test]
  #[ignore]
  async fn live_soundcloud_profile() {
    let m = Media::new();
    let p = m.sc_artist_page("WeallknowToBi").await.expect("profile");
    println!("{}: {} songs, {} albums, {} playlists, {} related, followers {:?}, image {}, bio {:?}", p.name, p.songs.len(), p.albums.len(), p.singles.len(), p.related.len(), p.followers, p.image.is_some(), p.bio);
    assert!(p.songs.len() >= 30 && !p.singles.is_empty() && !p.related.is_empty() && p.image.is_some());
    let first = p.singles.first().expect("playlist");
    let ts = m.album_page(&first.id).await.expect("playlist tracks");
    println!("{}: {} playable tracks", first.title, ts.len());
    assert!(ts.len() >= 3);
  }

  /// Live: SoundCloud's home shelves load with playable tracks.
  #[tokio::test]
  #[ignore]
  async fn live_soundcloud_shelves() {
    let m = Media::new();
    let v = m.sc_json("https://api-v2.soundcloud.com/mixed-selections", &[("limit", "20")]).await.expect("selections");
    assert!(v.get("collection").and_then(Value::as_array).is_some_and(|a| !a.is_empty()));
    let pl = m.sc_json("https://api-v2.soundcloud.com/system-playlists/soundcloud:system-playlists:trending-by-genre:hip-hop", &[]).await.expect("playlist");
    let n = pl.get("tracks").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    println!("hip-hop playlist: {n} tracks");
    assert!(n > 10);
    let shelves = sc_shelves_of(&m).await.expect("shelves");
    for sh in &shelves {
      println!("{}: {} tracks, first {:?}", sh.title, sh.tracks.len(), sh.tracks.first().map(|t| t.title.clone()));
    }
    assert!(shelves.len() >= 5 && shelves.iter().all(|x| x.tracks.len() >= 10), "got {}", shelves.len());
  }

  /// Live: the search finds the official video for a real song.
  #[tokio::test]
  #[ignore]
  async fn live_official_video_search() {
    let m = Media::new();
    let body = json!({"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"1.20250101.01.00","hl":"en","gl":"US"}},"query":"Foster The People Pumped Up Kicks","params":"EgWKAQIQAWoMEA4QChADEAQQCRAF"});
    let hits = parse_ytm_videos(&m.post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", body).await.unwrap());
    println!("{} hits, first: {:?}", hits.len(), hits.first());
    assert_eq!(pick_music_video("Pumped Up Kicks", "Foster The People", 239_000, &hits).as_deref(), Some("SDTZ7iX4vTQ"));
  }

  /// Live: an artist page has the songs, albums, videos and related artists, and an album opens with its songs.
  #[tokio::test]
  #[ignore]
  async fn live_artist_and_album_pages() {
    let m = Media::new();
    let p = m.artist_page("Foster The People").await.unwrap();
    println!("{}: {} songs, {} albums, {} singles, {} videos, {} related; image {:?}", p.name, p.songs.len(), p.albums.len(), p.singles.len(), p.videos.len(), p.related.len(), p.image.is_some());
    println!("live performances: {}, appears on: {}", p.live.len(), p.appears.len());
    assert!(p.songs.len() >= 50, "expected the full song list, got {}", p.songs.len());
    assert!(p.songs.iter().take(10).all(|t| t.duration_ms > 0), "songs should carry their length");
    assert!(p.albums.len() >= 3 && p.videos.len() >= 3 && p.related.len() >= 3);
    assert!(p.image.is_some());
    let album = &p.albums[0];
    let tracks = m.album_page(&album.id).await.unwrap();
    println!("album {:?}: {} tracks, first {:?} {}ms album={:?}", album.title, tracks.len(), tracks[0].title, tracks[0].duration_ms, tracks[0].album);
    assert!(tracks.len() >= 5 && tracks.iter().all(|t| t.duration_ms > 0 && t.album.is_some() && !t.artist.is_empty()));
    assert!(m.artist_page("zzzz not an artist qqqq 123").await.is_err());
  }
}
