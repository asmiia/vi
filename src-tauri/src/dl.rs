//! Saving songs as real files (Settings → Downloads): file names, streaming-playlist stitching and tags with cover art.
use std::path::{Path, PathBuf};

/// "Artist - Title" as a file name that is safe on Windows, macOS and Linux (no folders, no reserved characters).
pub(crate) fn safe_name(artist: &str, title: &str) -> String {
  let clean = |s: &str| -> String {
    s.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").trim_matches(|c: char| c == '.' || c == ' ').to_string()
  };
  let (a, t) = (clean(artist), clean(title));
  let mut n = match (a.is_empty(), t.is_empty()) {
    (true, true) => "Song".to_string(),
    (true, false) => t,
    (false, true) => a,
    (false, false) => format!("{a} - {t}"),
  };
  n = n.trim_matches(|c: char| c == '.' || c == ' ').to_string();
  if n.is_empty() {
    n = "Song".into();
  }
  // Windows refuses these names whatever the extension
  let up = n.to_ascii_uppercase();
  if ["CON", "PRN", "AUX", "NUL"].contains(&up.as_str()) || (up.len() == 4 && (up.starts_with("COM") || up.starts_with("LPT")) && up.as_bytes()[3].is_ascii_digit()) {
    n.push('_');
  }
  n.chars().take(120).collect()
}

/// A path in `dir` that does not exist yet: `name.ext`, then `name (2).ext`, ...
pub(crate) fn free_path(dir: &Path, name: &str, ext: &str) -> PathBuf {
  let first = dir.join(format!("{name}.{ext}"));
  if !first.exists() {
    return first;
  }
  (2..1000).map(|i| dir.join(format!("{name} ({i}).{ext}"))).find(|p| !p.exists()).unwrap_or_else(|| dir.join(format!("{name} (copy).{ext}")))
}

/// From a streaming playlist: the media-initialization file (if any) and the segment URLs, all made absolute.
pub(crate) fn parse_hls(text: &str, base: &str) -> (Option<String>, Vec<String>, Option<String>) {
  let base = reqwest::Url::parse(base).ok();
  let abs = |u: &str| base.as_ref().and_then(|b| b.join(u).ok()).map(|u| u.to_string()).unwrap_or_else(|| u.to_string());
  let mut init = None;
  let mut segs = vec![];
  let mut variant = None;
  let mut next_is_variant = false;
  for l in text.lines().map(str::trim) {
    if let Some(rest) = l.strip_prefix("#EXT-X-MAP:") {
      if let Some(u) = rest.split("URI=\"").nth(1).and_then(|s| s.split('"').next()) {
        init = Some(abs(u));
      }
    } else if l.starts_with("#EXT-X-STREAM-INF") {
      next_is_variant = true;
    } else if !l.is_empty() && !l.starts_with('#') {
      if next_is_variant && variant.is_none() {
        variant = Some(abs(l));
      }
      next_is_variant = false;
      segs.push(abs(l));
    }
  }
  if variant.is_some() {
    segs.clear(); // a master playlist lists streams, not segments
  }
  (init, segs, variant)
}

/// AAC settings read from the stream's initialization file (what an ADTS header must repeat for every frame).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Aac {
  profile: u8, // ADTS profile = object type - 1
  freq: u8,    // sampling frequency index
  chan: u8,
}

fn be32(b: &[u8]) -> usize {
  u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize
}

/// The boxes of an MP4 level: (type, payload). Stops quietly at damaged data.
fn boxes(d: &[u8]) -> Vec<([u8; 4], &[u8])> {
  let mut out = vec![];
  let mut i = 0;
  while i + 8 <= d.len() {
    let mut size = be32(&d[i..]);
    let ty = [d[i + 4], d[i + 5], d[i + 6], d[i + 7]];
    let mut head = 8;
    if size == 1 && i + 16 <= d.len() {
      size = u64::from_be_bytes(d[i + 8..i + 16].try_into().unwrap()) as usize;
      head = 16;
    } else if size == 0 {
      size = d.len() - i;
    }
    if size < head || i + size > d.len() {
      break;
    }
    out.push((ty, &d[i + head..i + size]));
    i += size;
  }
  out
}

fn find_box<'a>(d: &'a [u8], path: &[&[u8; 4]]) -> Option<&'a [u8]> {
  let (first, rest) = path.split_first()?;
  let b = boxes(d).into_iter().find(|(t, _)| t == *first)?.1;
  if rest.is_empty() { Some(b) } else { find_box(b, rest) }
}

fn desc(b: &[u8], i: &mut usize) -> Option<(u8, usize)> {
  let tag = *b.get(*i)?;
  *i += 1;
  let mut len = 0usize;
  for _ in 0..4 {
    let x = *b.get(*i)?;
    *i += 1;
    len = (len << 7) | (x & 0x7f) as usize;
    if x & 0x80 == 0 { break }
  }
  Some((tag, len))
}

/// Reads the AAC settings out of an initialization segment (moov / trak / mdia / minf / stbl / stsd / mp4a / esds).
pub(crate) fn aac_config(init: &[u8]) -> Option<Aac> {
  let stsd = find_box(init, &[b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stsd"])?;
  let entries = stsd.get(8..)?; // version/flags + entry count
  let mp4a = boxes(entries).into_iter().find(|(t, _)| t == b"mp4a")?.1;
  let esds = boxes(mp4a.get(28..)?).into_iter().find(|(t, _)| t == b"esds")?.1; // 28 bytes of audio sample entry fields come first
  let mut i = 4; // version/flags
  let (t, _) = desc(esds, &mut i)?;
  if t != 0x03 { return None }
  i += 3;
  let (t, _) = desc(esds, &mut i)?;
  if t != 0x04 { return None }
  i += 13;
  let (t, l) = desc(esds, &mut i)?;
  if t != 0x05 || l < 2 { return None }
  let a = esds.get(i..i + 2)?;
  let obj = a[0] >> 3;
  if obj == 0 || obj > 4 { return None }
  Some(Aac { profile: obj - 1, freq: ((a[0] & 7) << 1) | (a[1] >> 7), chan: (a[1] >> 3) & 0xf })
}

/// One media segment (moof + mdat) -> ADTS frames appended to `out`: every AAC frame gets the small header that makes the stream a plain .aac file.
pub(crate) fn segment_to_adts(seg: &[u8], c: Aac, out: &mut Vec<u8>) {
  let mut sizes: Vec<usize> = vec![];
  for (ty, body) in boxes(seg) {
    if &ty == b"moof" {
      sizes.clear();
      for (t2, traf) in boxes(body) {
        if &t2 != b"traf" { continue }
        let mut default_size = 0usize;
        for (t3, b) in boxes(traf) {
          if &t3 == b"tfhd" && b.len() >= 8 {
            let flags = be32(&b[0..4]) & 0xff_ffff;
            let mut i = 8; // version/flags + track id
            if flags & 0x1 != 0 { i += 8 }
            if flags & 0x2 != 0 { i += 4 }
            if flags & 0x8 != 0 { i += 4 }
            if flags & 0x10 != 0 && b.len() >= i + 4 { default_size = be32(&b[i..]) }
          } else if &t3 == b"trun" && b.len() >= 8 {
            let flags = be32(&b[0..4]) & 0xff_ffff;
            let n = be32(&b[4..8]);
            let mut i = 8;
            if flags & 0x1 != 0 { i += 4 }
            if flags & 0x4 != 0 { i += 4 }
            for _ in 0..n {
              if flags & 0x100 != 0 { i += 4 }
              let size = if flags & 0x200 != 0 { let v = if b.len() >= i + 4 { be32(&b[i..]) } else { 0 }; i += 4; v } else { default_size };
              if flags & 0x400 != 0 { i += 4 }
              if flags & 0x800 != 0 { i += 4 }
              sizes.push(size);
            }
          }
        }
      }
    } else if &ty == b"mdat" {
      let mut at = 0;
      for &sz in &sizes {
        if sz == 0 || at + sz > body.len() { break }
        let len = sz + 7;
        out.extend_from_slice(&[0xFF, 0xF1, (c.profile << 6) | (c.freq << 2) | (c.chan >> 2), ((c.chan & 3) << 6) | (len >> 11) as u8, (len >> 3) as u8, (((len & 7) as u8) << 5) | 0x1F, 0xFC]);
        out.extend_from_slice(&body[at..at + sz]);
        at += sz;
      }
      sizes.clear();
    }
  }
}

/// The file extension for a downloaded stream, from its content type or its URL. `None`: not a kind of audio we keep.
pub(crate) fn ext_for(content_type: &str, url: &str) -> Option<&'static str> {
  let c = content_type.to_ascii_lowercase();
  if c.contains("mp4") || c.contains("m4a") || c.contains("aac") { return Some("m4a") }
  if c.contains("mpeg") || c.contains("mp3") { return Some("mp3") }
  if c.contains("webm") { return Some("webm") }
  if c.contains("ogg") || c.contains("opus") { return Some("ogg") }
  if c.contains("flac") { return Some("flac") }
  let u = url.split('?').next().unwrap_or("").to_ascii_lowercase();
  [("m4a", "m4a"), (".mp4", "m4a"), (".mp3", "mp3"), (".webm", "webm"), (".ogg", "ogg"), (".opus", "ogg"), (".flac", "flac")].iter().find(|(s, _)| u.ends_with(s)).map(|(_, e)| *e)
}

/// Writes title, artist, album and the cover picture into the file (m4a, mp3, ogg and flac; webm has no tag support: left as it is).
/// Returns the length of the song in milliseconds when it could be read.
pub(crate) fn tag_file(path: &Path, title: &str, artist: &str, album: Option<&str>, cover: Option<Vec<u8>>) -> Option<u64> {
  use lofty::config::WriteOptions;
  use lofty::file::{AudioFile, TaggedFileExt};
  use lofty::picture::{MimeType, Picture, PictureType};
  use lofty::tag::{Accessor, Tag, TagExt};
  let mut f = lofty::read_from_path(path).ok()?;
  let ms = f.properties().duration().as_millis() as u64;
  let tag_type = f.primary_tag_type();
  if f.primary_tag().is_none() {
    f.insert_tag(Tag::new(tag_type));
  }
  let tag = f.primary_tag_mut()?;
  tag.set_title(title.to_string());
  tag.set_artist(artist.to_string());
  if let Some(a) = album.filter(|a| !a.is_empty()) {
    tag.set_album(a.to_string());
  }
  if let Some(bytes) = cover.filter(|b| b.len() > 100) {
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) { MimeType::Png } else { MimeType::Jpeg };
    tag.remove_picture_type(PictureType::CoverFront);
    tag.push_picture(Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, bytes));
  }
  tag.save_to_path(path, WriteOptions::default()).ok()?;
  Some(ms)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn file_names_are_safe() {
    assert_eq!(safe_name("AC/DC", "Back In Black"), "AC DC - Back In Black");
    assert_eq!(safe_name("", "A:B*C?"), "A B C");
    assert_eq!(safe_name("..", "..."), "Song");
    assert_eq!(safe_name("CON", ""), "CON_");
    assert!(!safe_name("a", &"x".repeat(500)).contains('/'));
    assert!(safe_name("a", &"x".repeat(500)).chars().count() <= 120);
  }

  #[test]
  fn free_path_never_overwrites() {
    let d = std::env::temp_dir().join(format!("vi-dl-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    let a = free_path(&d, "Song", "m4a");
    std::fs::write(&a, b"x").unwrap();
    let b = free_path(&d, "Song", "m4a");
    assert_ne!(a, b);
    assert!(b.to_string_lossy().contains("Song (2).m4a"));
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn playlists_are_stitched_from_init_and_segments() {
    let t = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:5,\nseg1.m4s\n#EXTINF:5,\nhttps://cdn.example/seg2.m4s\n#EXT-X-ENDLIST\n";
    let (init, segs, variant) = parse_hls(t, "https://a.example/x/playlist.m3u8?sig=1");
    assert_eq!(init.as_deref(), Some("https://a.example/x/init.mp4"));
    assert_eq!(segs, vec!["https://a.example/x/seg1.m4s", "https://cdn.example/seg2.m4s"]);
    assert!(variant.is_none());
    let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh.m3u8\n";
    let (_, s2, v) = parse_hls(master, "https://a.example/m/master.m3u8");
    assert!(s2.is_empty());
    assert_eq!(v.as_deref(), Some("https://a.example/m/low.m3u8"));
  }

  #[test]
  fn extensions_come_from_the_type_or_the_link() {
    assert_eq!(ext_for("audio/mp4", ""), Some("m4a"));
    assert_eq!(ext_for("audio/mpeg", ""), Some("mp3"));
    assert_eq!(ext_for("audio/webm", ""), Some("webm"));
    assert_eq!(ext_for("application/octet-stream", "https://x/y/file.mp3?z=1"), Some("mp3"));
    assert_eq!(ext_for("text/html", "https://x/y"), None);
  }

  fn mp4_box(ty: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut v = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
    v.extend_from_slice(ty);
    v.extend_from_slice(payload);
    v
  }

  #[test]
  fn fragmented_mp4_becomes_adts_frames() {
    // initialization: AAC-LC (object type 2), 44.1 kHz (index 4), stereo (2): AudioSpecificConfig 0x12 0x10
    let asc = [0x12u8, 0x10];
    let mut dsi = vec![0x05, 0x02];
    dsi.extend_from_slice(&asc);
    let mut dcd = vec![0x04, (13 + dsi.len()) as u8];
    dcd.extend_from_slice(&[0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    dcd.extend_from_slice(&dsi);
    let mut es = vec![0x03, (3 + dcd.len()) as u8, 0, 1, 0];
    es.extend_from_slice(&dcd);
    let mut esds = vec![0, 0, 0, 0];
    esds.extend_from_slice(&es);
    let mut mp4a = vec![0u8; 28];
    mp4a.extend_from_slice(&mp4_box(b"esds", &esds));
    let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    stsd.extend_from_slice(&mp4_box(b"mp4a", &mp4a));
    let init = mp4_box(b"moov", &mp4_box(b"trak", &mp4_box(b"mdia", &mp4_box(b"minf", &mp4_box(b"stbl", &mp4_box(b"stsd", &stsd))))));
    let cfg = aac_config(&init).expect("config");
    assert_eq!(cfg, Aac { profile: 1, freq: 4, chan: 2 });
    // a segment with two samples of 3 and 2 bytes: trun flags = sample sizes present (0x200)
    let mut trun = vec![0, 0, 2, 0, 0, 0, 0, 2];
    trun.extend_from_slice(&3u32.to_be_bytes());
    trun.extend_from_slice(&2u32.to_be_bytes());
    let tfhd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    let mut traf = mp4_box(b"tfhd", &tfhd);
    traf.extend_from_slice(&mp4_box(b"trun", &trun));
    let mut seg = mp4_box(b"moof", &mp4_box(b"traf", &traf));
    seg.extend_from_slice(&mp4_box(b"mdat", &[1, 2, 3, 4, 5]));
    let mut out = vec![];
    segment_to_adts(&seg, cfg, &mut out);
    assert_eq!(out.len(), (3 + 7) + (2 + 7));
    assert_eq!(&out[0..2], &[0xFF, 0xF1]);
    assert_eq!(out[2], (1 << 6) | (4 << 2)); // profile, frequency, channel high bit
    assert_eq!(((out[3] as usize & 3) << 11) | ((out[4] as usize) << 3) | (out[5] as usize >> 5), 10); // frame length incl. header
    assert_eq!(&out[7..10], &[1, 2, 3]);
    assert_eq!(&out[10 + 7..10 + 9], &[4, 5]);
  }
}
