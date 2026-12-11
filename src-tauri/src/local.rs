//! Local library: parallel folder scan + tag/cover parsing (lofty) and native playback (rodio on its own thread).
//! Covers are written once to a content-addressed disk cache (albums share one file) and served by the local
//! proxy, so a big library costs a few bytes of URL per track instead of megabytes of inlined images.

use lofty::prelude::*;
use rodio::{Decoder, OutputStream, Sink, Source};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
  fs::File,
  io::BufReader,
  path::{Path, PathBuf},
  sync::{
    Arc, Mutex,
    mpsc::{self, RecvTimeoutError, Sender},
  },
  thread,
  time::Duration,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::{
  eq::{EqShared, EqSource},
  proxy::Proxy,
};

const EXTS: [&str; 7] = ["mp3", "flac", "wav", "ogg", "m4a", "aac", "opus"];

/// Same shape as the frontend's `Track`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
  id: String,
  provider: &'static str,
  title: String,
  artist: String,
  album: Option<String>,
  art: Option<String>,
  duration_ms: u64,
  uri: String,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlayState {
  playing: bool,
  position_ms: u64,
  duration_ms: u64,
}

enum Cmd {
  Play(PathBuf),
  Pause,
  Resume,
  Seek(u64),
  Volume(f32),
}

pub struct Audio {
  tx: Mutex<Sender<Cmd>>,
  state: Arc<Mutex<PlayState>>,
  pub(crate) eq: Arc<EqShared>,
}

impl Audio {
  pub fn spawn() -> Self {
    let (tx, rx) = mpsc::channel::<Cmd>();
    let state = Arc::new(Mutex::new(PlayState::default()));
    let st = state.clone();
    let eq = Arc::new(EqShared::default());
    let eq_thread = eq.clone();
    // rodio's OutputStream isn't Send, so it lives on one dedicated thread and we talk to it over a channel.
    thread::spawn(move || {
      let Ok((_stream, handle)) = OutputStream::try_default() else { return };
      let mut sink: Option<Sink> = None;
      let mut vol = 1.0f32;
      loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
          Ok(Cmd::Play(path)) => {
            if let Some(old) = sink.take() {
              old.stop();
            }
            let dec = File::open(&path).ok().and_then(|f| Decoder::new(BufReader::new(f)).ok());
            if let (Some(dec), Ok(s)) = (dec, Sink::try_new(&handle)) {
              st.lock().unwrap().duration_ms = dec.total_duration().map_or(0, |d| d.as_millis() as u64);
              s.set_volume(vol);
              s.append(EqSource::new(dec.convert_samples::<f32>(), eq_thread.clone()));
              sink = Some(s);
            }
          }
          Ok(Cmd::Pause) => sink.iter().for_each(|s| s.pause()),
          Ok(Cmd::Resume) => sink.iter().for_each(|s| s.play()),
          Ok(Cmd::Seek(ms)) => sink.iter().for_each(|s| {
            let _ = s.try_seek(Duration::from_millis(ms));
          }),
          Ok(Cmd::Volume(v)) => {
            vol = v;
            sink.iter().for_each(|s| s.set_volume(v));
          }
          Err(RecvTimeoutError::Timeout) => {}
          Err(RecvTimeoutError::Disconnected) => break,
        }
        let mut g = st.lock().unwrap();
        match &sink {
          Some(s) => {
            g.playing = !s.is_paused() && !s.empty();
            g.position_ms = s.get_pos().as_millis() as u64;
          }
          None => g.playing = false,
        }
      }
    });
    Self { tx: Mutex::new(tx), state, eq }
  }

  fn send(&self, c: Cmd) {
    let _ = self.tx.lock().unwrap().send(c);
  }
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
  let Ok(rd) = std::fs::read_dir(dir) else { return };
  for e in rd.flatten() {
    let p = e.path();
    if p.is_dir() {
      walk(&p, out);
    } else if p.extension().and_then(|x| x.to_str()).is_some_and(|x| EXTS.contains(&x.to_lowercase().as_str())) {
      out.push(p);
    }
  }
}

/// Writes a cover once (named by its content hash) and returns its URL under `base`.
fn cache_cover(dir: &Path, base: &str, mime: &str, data: &[u8]) -> Option<String> {
  let ext = if mime.contains("png") {
    "png"
  } else if mime.contains("webp") {
    "webp"
  } else {
    "jpg"
  };
  let name = format!("{}.{ext}", &format!("{:x}", Sha256::digest(data))[..20]);
  let path = dir.join(&name);
  if !path.exists() {
    std::fs::write(&path, data).ok()?;
  }
  Some(format!("{base}/{name}"))
}

fn read_track(p: &Path, art_dir: &Path, art_base: &str) -> Track {
  let path = p.to_string_lossy().into_owned();
  let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
  let mut t = Track {
    id: path.clone(),
    provider: "local",
    title: stem,
    artist: "Unknown artist".into(),
    album: None,
    art: None,
    duration_ms: 0,
    uri: path,
  };
  if let Ok(tf) = lofty::read_from_path(p) {
    t.duration_ms = tf.properties().duration().as_millis() as u64;
    if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
      if let Some(x) = tag.title() {
        t.title = x.into_owned();
      }
      if let Some(x) = tag.artist() {
        t.artist = x.into_owned();
      }
      t.album = tag.album().map(|x| x.into_owned());
      t.art = tag.pictures().first().and_then(|pic| cache_cover(art_dir, art_base, pic.mime_type().map_or("image/jpeg", |m| m.as_str()), pic.data()));
    }
  }
  t
}

/// Reads every file's tags on all cores, keeping the original (sorted) order.
fn read_all(files: &[PathBuf], art_dir: &Path, art_base: &str) -> Vec<Track> {
  let threads = thread::available_parallelism().map_or(4, |n| n.get()).min(8);
  let chunk = files.len().div_ceil(threads).max(1);
  let mut out = Vec::with_capacity(files.len());
  thread::scope(|s| {
    let jobs: Vec<_> = files.chunks(chunk).map(|c| s.spawn(move || c.iter().map(|p| read_track(p, art_dir, art_base)).collect::<Vec<_>>())).collect();
    for j in jobs {
      out.extend(j.join().unwrap_or_default());
    }
  });
  out
}

#[derive(Serialize)]
pub struct Scan {
  roots: Vec<String>,
  tracks: Vec<Track>,
}

/// Native folder/file picker, then a recursive scan. With `paths` (saved from an earlier pick) it skips the dialog and
/// silently re-reads them, ignoring anything that has since been moved. Returns no tracks if the dialog is cancelled.
#[tauri::command]
pub async fn local_scan(app: AppHandle, proxy: State<'_, Proxy>, files: Option<bool>, paths: Option<Vec<String>>) -> Result<Scan, String> {
  let picked: Vec<PathBuf> = if let Some(p) = paths {
    p.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect()
  } else if files == Some(true) {
    let Some(v) = app.dialog().file().add_filter("Audio", &EXTS).blocking_pick_files() else { return Ok(Scan { roots: vec![], tracks: vec![] }) };
    v.into_iter().filter_map(|f| f.into_path().ok()).collect()
  } else {
    let Some(dir) = app.dialog().file().blocking_pick_folder() else { return Ok(Scan { roots: vec![], tracks: vec![] }) };
    vec![dir.into_path().map_err(|e| e.to_string())?]
  };
  let (art_dir, art_base) = (proxy.art_dir(), proxy.art_base());
  tauri::async_runtime::spawn_blocking(move || {
    let mut files = vec![];
    for p in &picked { if p.is_dir() { walk(p, &mut files) } else { files.push(p.clone()) } }
    files.sort();
    Scan { roots: picked.iter().map(|p| p.to_string_lossy().into_owned()).collect(), tracks: read_all(&files, &art_dir, &art_base) }
  })
  .await
  .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_play(audio: State<Audio>, path: String) {
  audio.send(Cmd::Play(path.into()));
}
#[tauri::command]
pub fn local_pause(audio: State<Audio>) {
  audio.send(Cmd::Pause);
}
#[tauri::command]
pub fn local_resume(audio: State<Audio>) {
  audio.send(Cmd::Resume);
}
#[tauri::command]
pub fn local_seek(audio: State<Audio>, ms: u64) {
  audio.send(Cmd::Seek(ms));
}
#[tauri::command]
pub fn local_volume(audio: State<Audio>, volume: f32) {
  audio.send(Cmd::Volume(volume.clamp(0.0, 1.0)));
}
#[tauri::command]
pub fn local_state(audio: State<Audio>) -> PlayState {
  audio.state.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("vinyl-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  #[test]
  fn walk_finds_only_audio() {
    let d = tmp("walk");
    std::fs::create_dir_all(d.join("sub")).unwrap();
    for f in ["a.mp3", "sub/b.FLAC", "c.txt"] {
      std::fs::write(d.join(f), b"").unwrap();
    }
    let mut out = vec![];
    walk(&d, &mut out);
    std::fs::remove_dir_all(&d).unwrap();
    assert_eq!(out.len(), 2);
  }

  #[test]
  fn covers_are_deduplicated_by_content() {
    let d = tmp("art");
    let a = cache_cover(&d, "http://x/art/T", "image/png", b"same bytes").unwrap();
    let b = cache_cover(&d, "http://x/art/T", "image/png", b"same bytes").unwrap();
    let c = cache_cover(&d, "http://x/art/T", "image/jpeg", b"other bytes").unwrap();
    let files = std::fs::read_dir(&d).unwrap().count();
    std::fs::remove_dir_all(&d).unwrap();
    assert_eq!(a, b);
    assert!(a.ends_with(".png") && c.ends_with(".jpg") && a != c);
    assert_eq!(files, 2);
  }

  #[test]
  fn parallel_read_keeps_order_and_survives_junk_files() {
    let d = tmp("par");
    let files: Vec<PathBuf> = (0..40).map(|i| d.join(format!("{i:02}.mp3"))).collect();
    for f in &files {
      std::fs::write(f, b"not audio").unwrap(); // unreadable tags: falls back to the file name
    }
    let t = read_all(&files, &d, "http://x");
    std::fs::remove_dir_all(&d).unwrap();
    assert_eq!(t.len(), 40);
    assert!(t.iter().enumerate().all(|(i, x)| x.title == format!("{i:02}")));
  }
}
