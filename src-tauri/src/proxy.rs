//! Tiny local audio proxy. The webview can't read cross-origin streams into Web Audio (the equalizer),
//! and YouTube's CDN sends no CORS headers, so streams go through here: we add CORS + Range support.
//! Locked down on purpose: loopback only, per-run secret token, and only known audio CDN hosts.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::StreamExt;
use rand::{Rng, distributions::Alphanumeric};
use std::{
  path::{Path, PathBuf},
  time::Duration,
};
use tauri::State;
use tokio::{
  io::{AsyncReadExt, AsyncWriteExt},
  net::{TcpListener, TcpStream},
  time::timeout,
};

pub struct Proxy {
  port: u16,
  token: String,
  art_dir: PathBuf,
  audio_dir: PathBuf,
}

impl Proxy {
  #[cfg(test)]
  pub(crate) fn port(&self) -> u16 {
    self.port
  }
  #[cfg(test)]
  pub(crate) fn token(&self) -> &str {
    &self.token
  }
  pub(crate) fn art_dir(&self) -> PathBuf {
    self.art_dir.clone()
  }
  /// URL prefix covers are served under, e.g. http://127.0.0.1:5000/art/TOKEN/<name>
  pub(crate) fn art_base(&self) -> String {
    format!("http://127.0.0.1:{}/art/{}", self.port, self.token)
  }
  /// Prefix of the picture cache route: http://127.0.0.1:5000/img/TOKEN (add ?u=<base64 url>)
  pub(crate) fn img_base(&self) -> String {
    format!("http://127.0.0.1:{}/img/{}", self.port, self.token)
  }
  pub(crate) fn url_for(&self, target: &str) -> String {
    format!("http://127.0.0.1:{}/p?t={}&u={}", self.port, self.token, URL_SAFE_NO_PAD.encode(target))
  }
}

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/// googlevideo only honours a link for the client that made it: its `c=` parameter says which, and the request must carry that
/// client's User-Agent or the answer is 403 (the same table Riff uses).
pub(crate) fn gv_ua(url: &str) -> &'static str {
  let c = reqwest::Url::parse(url).ok().and_then(|u| u.query_pairs().find(|(k, _)| k == "c").map(|(_, v)| v.to_ascii_uppercase())).unwrap_or_default();
  match c.as_str() {
    "ANDROID_VR" => "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    "IOS" => "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    "ANDROID_MUSIC" => "com.google.android.apps.youtube.music/7.27.52 (Linux; U; Android 14; en_US; Quest 3) gzip",
    "ANDROID_TESTSUITE" => "com.google.android.youtube/1.9 (Linux; U; Android 11; en_US) gzip",
    s if s.starts_with("TVHTML5") => "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36",
    s if s.starts_with("ANDROID") => "com.google.android.youtube/19.44.38 (Linux; U; Android 14; en_US; sdk_gphone64_x86_64 Build/UE1A.230829.036) gzip",
    _ => CHROME_UA,
  }
}

pub(crate) fn image_host(host: &str) -> bool {
  ["googleusercontent.com", "ggpht.com", "ytimg.com", "sndcdn.com", "scdn.co", "mzstatic.com", "dzcdn.net", "wikimedia.org", "wikipedia.org"]
    .iter()
    .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// Pictures from the web, kept on disk: the first request downloads (with retries: image CDNs refuse a burst of requests now and
/// then, which left blank cards), later ones, and later sessions, come straight from the cache folder.
async fn serve_img(sock: &mut TcpStream, rest: &str, token: &str, dir: &Path, http: &reqwest::Client) {
  let fail = |code: &str| format!("HTTP/1.1 {code}\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n");
  let (t, q) = rest.split_once('?').unwrap_or((rest, ""));
  let target = q.split('&').find_map(|kv| kv.strip_prefix("u=")).and_then(|b| URL_SAFE_NO_PAD.decode(b).ok()).and_then(|b| String::from_utf8(b).ok());
  let ok = target.as_deref().and_then(|u| reqwest::Url::parse(u).ok()).filter(|u| u.scheme() == "https").is_some_and(|u| u.host_str().is_some_and(image_host));
  let (true, Some(target)) = (t == token && ok, target) else {
    let _ = sock.write_all(fail("403 Forbidden").as_bytes()).await;
    return;
  };
  let stem = crate::audiocache::stem(&target);
  let find = |dir: &Path| ["jpg", "png", "webp"].iter().map(|e| format!("{stem}.{e}")).find(|n| dir.join(n).is_file());
  // cached pictures are used as they are; after a week the next request fetches a fresh copy (the old one stays if that fails)
  let old = find(dir);
  let fresh = old.as_ref().is_some_and(|n| std::fs::metadata(dir.join(n)).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < Duration::from_secs(7 * 24 * 3600)));
  let name = match old.clone().filter(|_| fresh) {
    Some(n) => n,
    None => {
      let mut got = None;
      for attempt in 0..3u64 {
        if let Ok(r) = http.get(&target).send().await {
          let ct = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
          if r.status().is_success() && ct.starts_with("image/") {
            let ext = if ct.contains("png") { "png" } else if ct.contains("webp") { "webp" } else { "jpg" };
            if let Ok(bytes) = r.bytes().await {
              if !bytes.is_empty() && bytes.len() < 12 << 20 {
                got = Some((ext, bytes));
                break;
              }
            }
          }
        }
        tokio::time::sleep(Duration::from_millis(300 * (attempt + 1))).await;
      }
      let Some((ext, bytes)) = got else {
        match old {
          Some(n) => { serve_art(sock, &format!("{token}/{n}"), token, dir).await; } // offline or refused: the copy we have
          None => { let _ = sock.write_all(fail("502 Bad Gateway").as_bytes()).await; }
        }
        return;
      };
      let n = format!("{stem}.{ext}");
      let _ = tokio::fs::create_dir_all(dir).await;
      let _ = tokio::fs::write(dir.join(&n), &bytes).await;
      n
    }
  };
  serve_art(sock, &format!("{token}/{name}"), token, dir).await;
}

fn allowed_host(host: &str) -> bool {
  ["googlevideo.com", "sndcdn.com", "soundcloud.cloud", "soundcloud.com"]
    .iter()
    .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// Every URL in an HLS playlist (segment lines and URI="..." attributes) becomes a proxy URL.
fn rewrite_playlist(text: &str, base: &str, port: u16, token: &str) -> String {
  let base = reqwest::Url::parse(base).ok();
  let prox = |u: &str| -> String {
    match base.as_ref().and_then(|b| b.join(u).ok()) {
      Some(abs) => format!("http://127.0.0.1:{port}/p?t={token}&u={}", URL_SAFE_NO_PAD.encode(abs.as_str())),
      None => u.to_string(),
    }
  };
  text
    .lines()
    .map(|l| {
      if l.is_empty() {
        String::new()
      } else if let Some(i) = l.find("URI=\"").filter(|_| l.starts_with('#')) {
        let (head, rest) = l.split_at(i + 5);
        match rest.split_once('"') {
          Some((u, tail)) => format!("{head}{}\"{tail}", prox(u)),
          None => l.to_string(),
        }
      } else if l.starts_with('#') {
        l.to_string()
      } else {
        prox(l.trim())
      }
    })
    .collect::<Vec<_>>()
    .join("\n")
    + "\n"
}

/// (token, upstream url, Range header) from a raw HTTP request, or None if it isn't a valid GET /p.
fn parse_request(raw: &str) -> Option<(String, String, Option<String>)> {
  let mut lines = raw.lines();
  let mut first = lines.next()?.split_whitespace();
  if first.next()? != "GET" {
    return None;
  }
  let url = reqwest::Url::parse(&format!("http://127.0.0.1{}", first.next()?)).ok()?;
  if url.path() != "/p" {
    return None;
  }
  let q = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
  let target = String::from_utf8(URL_SAFE_NO_PAD.decode(q("u")?).ok()?).ok()?;
  let range = lines.take_while(|l| !l.is_empty()).find_map(|l| l.strip_prefix("Range:").or_else(|| l.strip_prefix("range:")).map(|v| v.trim().to_string()));
  Some((q("t")?, target, range))
}

const CORS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n";

fn valid_art_name(n: &str) -> bool {
  n.split_once('.').is_some_and(|(stem, ext)| stem.len() == 20 && stem.bytes().all(|b| b.is_ascii_hexdigit()) && matches!(ext, "jpg" | "png" | "webp"))
}

/// Cached songs: /aud/TOKEN/<hash>.<ext>, with Range support (seeking) and the same strict name check.
async fn serve_audio(sock: &mut TcpStream, rest: &str, token: &str, dir: &Path, range: Option<String>) {
  use tokio::io::AsyncSeekExt;
  let name = rest.split('?').next().unwrap_or("");
  let Some((_, name)) = name.split_once('/').filter(|(t, n)| *t == token && crate::audiocache::valid_name(n)) else {
    let _ = sock.write_all(format!("HTTP/1.1 403 Forbidden\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    return;
  };
  let Ok(mut f) = tokio::fs::File::open(dir.join(name)).await else {
    let _ = sock.write_all(format!("HTTP/1.1 404 Not Found\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    return;
  };
  let total = f.metadata().await.map(|m| m.len()).unwrap_or(0);
  // "bytes=a-b" / "bytes=a-"
  let (start, end) = range
    .as_deref()
    .and_then(|r| r.strip_prefix("bytes="))
    .and_then(|r| r.split_once('-'))
    .map(|(a, b)| (a.parse::<u64>().unwrap_or(0), b.parse::<u64>().ok().unwrap_or(total.saturating_sub(1))))
    .unwrap_or((0, total.saturating_sub(1)));
  let end = end.min(total.saturating_sub(1));
  if total == 0 || start > end {
    let _ = sock.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\n{CORS}Content-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    return;
  }
  let ct = match name.rsplit('.').next() {
    Some("webm") => "audio/webm",
    Some("m4a") | Some("mp4") => "audio/mp4",
    Some("mp3") => "audio/mpeg",
    Some("aac") => "audio/aac",
    _ => "audio/ogg",
  };
  let partial = range.is_some();
  let mut head = format!("HTTP/1.1 {}\r\n{CORS}Accept-Ranges: bytes\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n", if partial { "206 Partial Content" } else { "200 OK" }, end - start + 1);
  if partial {
    head.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
  }
  head.push_str("\r\n");
  if sock.write_all(head.as_bytes()).await.is_err() || f.seek(std::io::SeekFrom::Start(start)).await.is_err() {
    return;
  }
  let mut left = end - start + 1;
  let mut buf = vec![0u8; 64 * 1024];
  while left > 0 {
    let want = buf.len().min(left as usize);
    match f.read(&mut buf[..want]).await {
      Ok(0) | Err(_) => return,
      Ok(k) => {
        if sock.write_all(&buf[..k]).await.is_err() {
          return; // the player seeked or stopped
        }
        left -= k as u64;
      }
    }
  }
}

/// Cached cover art: /art/TOKEN/<hash>.<ext>, strict file-name check so nothing outside the cache can be read.
async fn serve_art(sock: &mut TcpStream, rest: &str, token: &str, dir: &Path) {
  let name = rest.split('?').next().unwrap_or("");
  let Some((_, name)) = name.split_once('/').filter(|(t, n)| *t == token && valid_art_name(n)) else {
    let _ = sock.write_all(format!("HTTP/1.1 403 Forbidden\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    return;
  };
  match tokio::fs::read(dir.join(name)).await {
    Ok(bytes) => {
      let ct = match name.rsplit('.').next() {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
      };
      let head = format!("HTTP/1.1 200 OK\r\n{CORS}Content-Type: {ct}\r\nContent-Length: {}\r\nCache-Control: max-age=31536000, immutable\r\nConnection: close\r\n\r\n", bytes.len());
      let _ = sock.write_all(head.as_bytes()).await;
      let _ = sock.write_all(&bytes).await;
    }
    Err(_) => {
      let _ = sock.write_all(format!("HTTP/1.1 404 Not Found\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    }
  }
}

async fn handle(mut sock: TcpStream, http: reqwest::Client, token: String, art_dir: PathBuf, audio_dir: PathBuf, port: u16) {
  let mut buf = vec![0u8; 8192];
  let Ok(Ok(n)) = timeout(Duration::from_secs(10), sock.read(&mut buf)).await else { return };
  let raw = String::from_utf8_lossy(&buf[..n]).into_owned();

  if raw.starts_with("OPTIONS") {
    let _ = sock.write_all(format!("HTTP/1.1 204 No Content\r\n{CORS}Connection: close\r\n\r\n").as_bytes()).await;
    return;
  }
  if let Some(rest) = raw.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|p| p.strip_prefix("/img/")) {
    serve_img(&mut sock, rest, &token, &art_dir, &http).await;
    return;
  }
  if let Some(rest) = raw.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|p| p.strip_prefix("/art/")) {
    serve_art(&mut sock, rest, &token, &art_dir).await;
    return;
  }
  if let Some(rest) = raw.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|p| p.strip_prefix("/aud/")) {
    let range = raw.lines().skip(1).take_while(|l| !l.is_empty()).find_map(|l| l.strip_prefix("Range:").or_else(|| l.strip_prefix("range:")).map(|v| v.trim().to_string()));
    serve_audio(&mut sock, rest, &token, &audio_dir, range).await;
    return;
  }
  let reject = |code: &str| format!("HTTP/1.1 {code}\r\n{CORS}Content-Length: 0\r\nConnection: close\r\n\r\n");
  let Some((t, target, range)) = parse_request(&raw) else {
    let _ = sock.write_all(reject("400 Bad Request").as_bytes()).await;
    return;
  };
  let ok_host = reqwest::Url::parse(&target).ok().filter(|u| u.scheme() == "https").and_then(|u| u.host_str().map(allowed_host)).unwrap_or(false);
  if t != token || !ok_host {
    let _ = sock.write_all(reject("403 Forbidden").as_bytes()).await;
    return;
  }

  let mut req = http.get(&target).header("User-Agent", gv_ua(&target));
  if let Some(r) = range {
    req = req.header("Range", r);
  }
  let Ok(up) = req.send().await else {
    let _ = sock.write_all(reject("502 Bad Gateway").as_bytes()).await;
    return;
  };
  let h = |name: &str| up.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_owned);
  // a streaming playlist: read it (they are small) and point every line at the proxy too
  if h("content-type").is_some_and(|c| c.to_ascii_lowercase().contains("mpegurl")) || reqwest::Url::parse(&target).is_ok_and(|u| u.path().ends_with(".m3u8") || u.path().contains("hls_playlist")) {
    if let Ok(bytes) = up.bytes().await {
      if bytes.len() < 4 << 20 && bytes.starts_with(b"#EXTM3U") {
        let body = rewrite_playlist(&String::from_utf8_lossy(&bytes), &target, port, &token);
        let head = format!("HTTP/1.1 200 OK\r\n{CORS}Content-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        let _ = sock.write_all(head.as_bytes()).await;
        let _ = sock.write_all(body.as_bytes()).await;
        return;
      }
      let _ = sock.write_all(format!("HTTP/1.1 200 OK\r\n{CORS}Content-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).as_bytes()).await;
      let _ = sock.write_all(&bytes).await;
    }
    return;
  }
  let mut head = format!("HTTP/1.1 {} {}\r\n{CORS}Accept-Ranges: bytes\r\nConnection: close\r\n", up.status().as_u16(), up.status().canonical_reason().unwrap_or("OK"));
  for (name, key) in [("Content-Type", "content-type"), ("Content-Length", "content-length"), ("Content-Range", "content-range")] {
    if let Some(v) = h(key) {
      head.push_str(&format!("{name}: {v}\r\n"));
    }
  }
  head.push_str("\r\n");
  if sock.write_all(head.as_bytes()).await.is_err() {
    return;
  }
  let mut body = up.bytes_stream();
  while let Some(Ok(chunk)) = body.next().await {
    if sock.write_all(&chunk).await.is_err() {
      return; // the player seeked or stopped: just drop the upstream request
    }
  }
}

pub async fn start(art_dir: PathBuf) -> Proxy {
  let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind audio proxy");
  let port = listener.local_addr().expect("proxy addr").port();
  let token: String = rand::thread_rng().sample_iter(&Alphanumeric).take(32).map(char::from).collect();
  let http = reqwest::Client::builder()
    .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
    .connect_timeout(Duration::from_secs(10))
    // IPv4 only: googlevideo links are bound to the IP yt-dlp used (forced to IPv4 too). On a dual-stack PC the proxy
    // could otherwise connect over IPv6 and get "403 Forbidden" for a link made for the IPv4 address.
    .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
    .build()
    .expect("proxy http client");
  let t = token.clone();
  let dir = art_dir.clone();
  let audio_dir = art_dir.parent().map(|p| p.join("audio")).unwrap_or_else(|| art_dir.join("audio"));
  let _ = std::fs::create_dir_all(&audio_dir);
  let adir = audio_dir.clone();
  tauri::async_runtime::spawn(async move {
    loop {
      if let Ok((sock, _)) = listener.accept().await {
        tauri::async_runtime::spawn(handle(sock, http.clone(), t.clone(), dir.clone(), adir.clone(), port));
      }
    }
  });
  Proxy { port, token, art_dir, audio_dir }
}

/// Where the picture cache answers (the page adds `?u=<base64url of the picture URL>`).
#[tauri::command]
pub fn img_base(proxy: State<Proxy>) -> String {
  proxy.img_base()
}

/// Turns a CDN stream URL into a CORS-enabled local one the equalizer can read.
#[tauri::command]
pub fn proxy_url(proxy: State<Proxy>, url: String) -> Result<String, String> {
  if let Some(name) = url.strip_prefix("cache:") {
    // a song kept on disk
    return if crate::audiocache::valid_name(name) && proxy.audio_dir.join(name).is_file() { Ok(format!("http://127.0.0.1:{}/aud/{}/{}", proxy.port, proxy.token, name)) } else { Err("cached song is gone".into()) };
  }
  let ok = reqwest::Url::parse(&url).ok().filter(|u| u.scheme() == "https").and_then(|u| u.host_str().map(allowed_host)).unwrap_or(false);
  if !ok {
    return Err("not an allowed audio host".into());
  }
  Ok(proxy.url_for(&url))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_audio_cdns_are_allowed() {
    assert!(allowed_host("rr1---sn-abc.googlevideo.com"));
    assert!(allowed_host("cf-media.sndcdn.com"));
    assert!(!allowed_host("evil.com"));
    assert!(!allowed_host("googlevideo.com.evil.com"));
    assert!(!allowed_host("notgooglevideo.com"));
  }

  #[test]
  fn art_names_cannot_escape_the_cache() {
    assert!(valid_art_name("0123456789abcdef0123.jpg"));
    assert!(!valid_art_name("../secret.jpg"));
    assert!(!valid_art_name("0123456789abcdef0123.exe"));
    assert!(!valid_art_name("0123456789abcdef01.jpg"));
    assert!(!valid_art_name("0123456789abcdef012g.png"));
  }

  #[test]
  fn parses_request_with_range() {
    let u = URL_SAFE_NO_PAD.encode("https://x.googlevideo.com/a?b=1");
    let raw = format!("GET /p?t=TOK&u={u} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=100-\r\n\r\n");
    assert_eq!(parse_request(&raw), Some(("TOK".into(), "https://x.googlevideo.com/a?b=1".into(), Some("bytes=100-".into()))));
    assert_eq!(parse_request("POST /p HTTP/1.1\r\n\r\n"), None);
    assert_eq!(parse_request("GET /other?t=1&u=aaaa HTTP/1.1\r\n\r\n"), None);
  }
}

#[cfg(test)]
mod playlist_tests {
  use super::*;

  #[test]
  fn playlist_urls_go_through_the_proxy() {
    let src = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4.0,\nhttps://rr1.googlevideo.com/seg/1\nseg2.ts\n";
    let out = rewrite_playlist(src, "https://manifest.googlevideo.com/api/p.m3u8", 5000, "TOK");
    let enc = |u: &str| URL_SAFE_NO_PAD.encode(u);
    assert!(out.contains(&format!("URI=\"http://127.0.0.1:5000/p?t=TOK&u={}\"", enc("https://manifest.googlevideo.com/api/init.mp4"))));
    assert!(out.contains(&format!("http://127.0.0.1:5000/p?t=TOK&u={}", enc("https://rr1.googlevideo.com/seg/1"))));
    assert!(out.contains(&format!("http://127.0.0.1:5000/p?t=TOK&u={}", enc("https://manifest.googlevideo.com/api/seg2.ts"))));
    assert!(out.starts_with("#EXTM3U\n"));
  }
}

#[cfg(test)]
mod ua_tests {
  use super::*;

  #[test]
  fn user_agent_follows_the_client_that_made_the_link() {
    assert!(gv_ua("https://rr1.googlevideo.com/videoplayback?c=ANDROID_VR&x=1").contains("oculus"));
    assert!(gv_ua("https://rr1.googlevideo.com/videoplayback?c=TVHTML5&x=1").contains("SMART-TV"));
    assert!(gv_ua("https://rr1.googlevideo.com/videoplayback?c=IOS").contains("ios"));
    assert_eq!(gv_ua("https://rr1.googlevideo.com/videoplayback?c=WEB_CREATOR"), CHROME_UA);
    assert_eq!(gv_ua("https://rr1.googlevideo.com/videoplayback?c=WEB_EMBEDDED_PLAYER"), CHROME_UA);
    assert_eq!(gv_ua("https://cf-media.sndcdn.com/x.mp3"), CHROME_UA);
  }
}
