//! Songs you have played are kept on disk (YouTube and SoundCloud audio), so playing them again starts instantly,
//! without asking YouTube again, and works offline. Unlimited by default (`CAP`); lower it to delete the oldest files first.

use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::{
  collections::HashSet,
  path::{Path, PathBuf},
  sync::Mutex,
  time::{Duration, SystemTime},
};
use tauri::Manager;
use tokio::io::AsyncWriteExt;

pub const EXTS: [&str; 6] = ["webm", "m4a", "mp3", "ogg", "mp4", "aac"];
const CAP: u64 = u64::MAX; // unlimited: only "Clear cache" empties it
const MAX_FILE: u64 = 80 << 20; // a single song bigger than this (a 3 hour mix) is not kept

static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

pub fn dir(app: &tauri::AppHandle) -> Option<PathBuf> {
  app.path().app_cache_dir().ok().map(|d| d.join("audio"))
}

/// File name stem for a song: the first 20 hex digits of sha256(uri).
pub fn stem(uri: &str) -> String {
  Sha256::digest(uri.as_bytes()).iter().take(10).map(|b| format!("{b:02x}")).collect()
}

/// Strict name check (also used by the proxy): nothing outside the cache folder can be named.
pub fn valid_name(n: &str) -> bool {
  n.split_once('.').is_some_and(|(s, e)| s.len() == 20 && s.bytes().all(|b| b.is_ascii_hexdigit()) && EXTS.contains(&e))
}

/// The cached file for a song, if there is one (and marks it as just used, so the oldest-first cleanup keeps it).
pub fn find(dir: &Path, uri: &str) -> Option<String> {
  let s = stem(uri);
  EXTS.iter().map(|e| format!("{s}.{e}")).find(|n| dir.join(n).is_file()).inspect(|n| {
    let _ = std::fs::File::options().write(true).open(dir.join(n)).and_then(|f| f.set_modified(SystemTime::now()));
  })
}

fn ext_for(url: &str, content_type: Option<&str>) -> &'static str {
  let hay = format!("{url} {}", content_type.unwrap_or(""));
  if hay.contains("webm") {
    "webm"
  } else if hay.contains("mp4a") || hay.contains("m4a") || hay.contains("audio%2Fmp4") || hay.contains("audio/mp4") {
    "m4a"
  } else if hay.contains("mpeg") || hay.contains("mp3") {
    "mp3"
  } else if hay.contains("ogg") {
    "ogg"
  } else {
    "mp4"
  }
}

/// Downloads a song in the background. Quietly gives up on any problem: the cache is only ever a shortcut.
pub async fn store(http: reqwest::Client, url: String, dir: PathBuf, uri: String) {
  let s = stem(&uri);
  {
    let mut g = BUSY.lock().unwrap();
    if !g.get_or_insert_with(HashSet::new).insert(s.clone()) {
      return; // already downloading
    }
  }
  let _ = download(&http, &url, &dir, &s).await;
  if let Some(set) = BUSY.lock().unwrap().as_mut() {
    set.remove(&s);
  }
}

async fn download(http: &reqwest::Client, url: &str, dir: &Path, s: &str) -> Option<()> {
  tokio::fs::create_dir_all(dir).await.ok()?;
  if EXTS.iter().any(|e| dir.join(format!("{s}.{e}")).is_file()) {
    return Some(());
  }
  let r = http.get(url).timeout(Duration::from_secs(180)).send().await.ok()?;
  if !r.status().is_success() {
    return None;
  }
  let len = r.content_length().filter(|l| *l > 0 && *l <= MAX_FILE)?;
  let ext = ext_for(url, r.headers().get("content-type").and_then(|v| v.to_str().ok()));
  let tmp = dir.join(format!("{s}.part"));
  let mut f = tokio::fs::File::create(&tmp).await.ok()?;
  let mut body = r.bytes_stream();
  let mut got = 0u64;
  while let Some(chunk) = body.next().await {
    let Ok(chunk) = chunk else {
      let _ = tokio::fs::remove_file(&tmp).await;
      return None;
    };
    got += chunk.len() as u64;
    if f.write_all(&chunk).await.is_err() {
      let _ = tokio::fs::remove_file(&tmp).await;
      return None;
    }
  }
  drop(f);
  if got != len {
    let _ = tokio::fs::remove_file(&tmp).await; // cut short: never keep half a song
    return None;
  }
  tokio::fs::rename(&tmp, dir.join(format!("{s}.{ext}"))).await.ok()?;
  prune(dir);
  Some(())
}

/// Deletes the least recently used songs until the folder is under the cap.
fn prune(dir: &Path) {
  let mut files: Vec<(SystemTime, u64, PathBuf)> = std::fs::read_dir(dir)
    .into_iter()
    .flatten()
    .flatten()
    .filter_map(|e| {
      let m = e.metadata().ok()?;
      m.is_file().then(|| (m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len(), e.path()))
    })
    .collect();
  let mut total: u64 = files.iter().map(|f| f.1).sum();
  files.sort_by_key(|f| f.0);
  for (_, len, p) in files {
    if total <= CAP {
      break;
    }
    if std::fs::remove_file(&p).is_ok() {
      total -= len;
    }
  }
}

/// Total size of the cached songs.
pub fn size(dir: &Path) -> u64 {
  std::fs::read_dir(dir).map(|r| r.flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()).unwrap_or(0)
}

/// Deletes every cached song; returns the bytes freed.
pub fn clear(dir: &Path) -> u64 {
  let mut freed = 0;
  for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
    if let Ok(m) = e.metadata() {
      if m.is_file() && std::fs::remove_file(e.path()).is_ok() {
        freed += m.len();
      }
    }
  }
  freed
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_are_stable_and_strict() {
    let a = stem("https://www.youtube.com/watch?v=abc");
    assert_eq!(a.len(), 20);
    assert_eq!(a, stem("https://www.youtube.com/watch?v=abc"));
    assert_ne!(a, stem("https://www.youtube.com/watch?v=abd"));
    assert!(valid_name(&format!("{a}.webm")));
    assert!(!valid_name("../x.webm"));
    assert!(!valid_name(&format!("{a}.exe")));
    assert!(!valid_name(&format!("{a}")));
  }

  #[test]
  fn type_comes_from_the_link_or_header() {
    assert_eq!(ext_for("https://x/y?mime=audio%2Fwebm&a=1", None), "webm");
    assert_eq!(ext_for("https://x/y?mime=audio%2Fmp4", None), "m4a");
    assert_eq!(ext_for("https://x/y", Some("audio/mpeg")), "mp3");
  }

  #[test]
  fn size_and_clear_work() {
    let d = std::env::temp_dir().join(format!("vi-audiocache-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("a.webm"), vec![0u8; 10]).unwrap();
    assert_eq!(size(&d), 10);
    assert_eq!(clear(&d), 10);
    assert_eq!(size(&d), 0);
    let _ = std::fs::remove_dir_all(&d);
  }
}
