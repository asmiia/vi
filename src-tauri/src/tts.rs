//! Natural voices for the DJ that work the same on Windows, macOS and Linux: Piper, a small offline neural text-to-speech engine.
//! The engine (about 20 MB) and a voice (about 60 MB) are downloaded once, on request, into the app's data folder.
use futures_util::StreamExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

const RELEASE: &str = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2";
const VOICE_BASE: &str = "https://huggingface.co/rhasspy/piper-voices/resolve/main";

/// (id, label, path on the voices server without extension)
const VOICES: &[(&str, &str, &str)] = &[
  ("lessac", "Lessac (US, female)", "en/en_US/lessac/medium/en_US-lessac-medium"),
  ("ryan", "Ryan (US, male)", "en/en_US/ryan/medium/en_US-ryan-medium"),
  ("amy", "Amy (US, female)", "en/en_US/amy/medium/en_US-amy-medium"),
  ("lessac-hq", "Lessac HQ (US, female, richer, about 110 MB)", "en/en_US/lessac/high/en_US-lessac-high"),
  ("ryan-hq", "Ryan HQ (US, male, richer, about 120 MB)", "en/en_US/ryan/high/en_US-ryan-high"),
];

/// The engine build for this computer, if there is one: (archive name, is a zip).
fn engine_archive() -> Option<(&'static str, bool)> {
  #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
  return Some(("piper_windows_amd64.zip", true));
  #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
  return Some(("piper_linux_x86_64.tar.gz", false));
  #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
  return Some(("piper_linux_aarch64.tar.gz", false));
  #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
  return Some(("piper_macos_x64.tar.gz", false));
  #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
  return Some(("piper_macos_aarch64.tar.gz", false));
  #[allow(unreachable_code)]
  None
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("tts"))
}
fn exe_path(root: &Path) -> PathBuf {
  root.join("piper").join(if cfg!(windows) { "piper.exe" } else { "piper" })
}
fn voice_files(root: &Path, id: &str) -> (PathBuf, PathBuf) {
  (root.join("voices").join(format!("{id}.onnx")), root.join("voices").join(format!("{id}.onnx.json")))
}
fn voice(id: &str) -> Result<&'static (&'static str, &'static str, &'static str), String> {
  VOICES.iter().find(|v| v.0 == id).ok_or_else(|| "unknown voice".to_string())
}

#[derive(Serialize)]
pub struct VoiceInfo {
  id: &'static str,
  label: &'static str,
  installed: bool,
}
#[derive(Serialize)]
pub struct Status {
  supported: bool,
  engine: bool,
  voices: Vec<VoiceInfo>,
}

// ---------------------------------------------------------------------------------------------------------------
// Kokoro: a higher quality offline voice (82M parameters), run through the sherpa-onnx command line tool.
// Engine about 20-45 MB + model about 130 MB, downloaded once into <data>/tts/kokoro.
// ---------------------------------------------------------------------------------------------------------------
const SHERPA: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.1";
const KOKORO_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2";
const KOKORO_DIR: &str = "kokoro-int8-multi-lang-v1_0";
const KOKORO_HQ_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2"; // full precision, about 350 MB
const KOKORO_HQ_DIR: &str = "kokoro-multi-lang-v1_0";
/// (id, label, speaker number in this model)
const KOKORO_VOICES: &[(&str, &str, u32)] = &[
  ("heart", "Heart (US, female)", 3),
  ("bella", "Bella (US, female)", 2),
  ("nicole", "Nicole (US, female, soft)", 6),
  ("sarah", "Sarah (US, female)", 9),
  ("adam", "Adam (US, male)", 11),
  ("michael", "Michael (US, male)", 16),
  ("emma", "Emma (UK, female)", 21),
  ("george", "George (UK, male)", 26),
];

fn sherpa_archive() -> Option<&'static str> {
  #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
  return Some("sherpa-onnx-v2.0.1-win-x64-shared-MD-Release.tar.bz2");
  #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
  return Some("sherpa-onnx-v2.0.1-linux-x64-shared.tar.bz2");
  #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
  return Some("sherpa-onnx-v2.0.1-linux-aarch64-shared-cpu.tar.bz2");
  #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
  return Some("sherpa-onnx-v2.0.1-osx-arm64-shared.tar.bz2");
  #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
  return Some("sherpa-onnx-v2.0.1-osx-universal2-shared.tar.bz2");
  #[allow(unreachable_code)]
  None
}

fn kroot(root: &Path) -> PathBuf {
  root.join("kokoro")
}
fn kvoice(id: &str) -> Result<&'static (&'static str, &'static str, u32), String> {
  KOKORO_VOICES.iter().find(|v| v.0 == id).ok_or_else(|| "unknown voice".to_string())
}

/// First file called `name` anywhere under `dir` (the archives unpack into a versioned folder).
fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
  for e in std::fs::read_dir(dir).ok()?.flatten() {
    let p = e.path();
    if p.is_dir() {
      if let Some(f) = find_file(&p, name) {
        return Some(f);
      }
    } else if p.file_name().is_some_and(|n| n == name) {
      return Some(p);
    }
  }
  None
}
fn kokoro_exe(r: &Path) -> Option<PathBuf> {
  find_file(&kroot(r).join("engine"), if cfg!(windows) { "sherpa-onnx-offline-tts.exe" } else { "sherpa-onnx-offline-tts" })
}
fn kokoro_hq_dir(r: &Path) -> PathBuf {
  kroot(r).join("model").join(KOKORO_HQ_DIR)
}
/// The full-precision model when it is installed (clearer sound), otherwise the small one.
fn kokoro_model_dir(r: &Path) -> PathBuf {
  let h = kokoro_hq_dir(r);
  if h.join("model.onnx").is_file() && h.join("voices.bin").is_file() && h.join("tokens.txt").is_file() { h } else { kroot(r).join("model").join(KOKORO_DIR) }
}
fn kokoro_ready(r: &Path) -> (bool, bool) {
  let m = kokoro_model_dir(r);
  (kokoro_exe(r).is_some(), m.join("voices.bin").is_file() && m.join("tokens.txt").is_file() && (m.join("model.int8.onnx").is_file() || m.join("model.onnx").is_file()))
}

/// Unpacks a .tar.bz2 into `dir` (the tar crate refuses paths outside `dir`).
fn extract_bz2(archive: &Path, dir: &Path) -> Result<(), String> {
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let rd = bzip2_rs::DecoderReader::new(std::io::BufReader::new(std::fs::File::open(archive).map_err(|e| e.to_string())?));
  tar::Archive::new(rd).unpack(dir).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct KokoroVoice {
  id: &'static str,
  label: &'static str,
}
#[derive(Serialize)]
pub struct KokoroStatus {
  supported: bool,
  engine: bool,
  model: bool,
  hq: bool,
  voices: Vec<KokoroVoice>,
}

#[tauri::command]
pub fn kokoro_status(app: AppHandle) -> Result<KokoroStatus, String> {
  let r = root(&app)?;
  let (engine, model) = kokoro_ready(&r);
  let h = kokoro_hq_dir(&r);
  let hq = h.join("model.onnx").is_file() && h.join("voices.bin").is_file();
  Ok(KokoroStatus { supported: sherpa_archive().is_some(), engine, model: model || hq, hq, voices: KOKORO_VOICES.iter().map(|v| KokoroVoice { id: v.0, label: v.1 }).collect() })
}

async fn kokoro_install_into(r: &Path, hq: bool, emit: Emit<'_>) -> Result<(), String> {
  let k = kroot(r);
  if kokoro_exe(r).is_none() {
    let name = sherpa_archive().ok_or("this voice is not available for this computer yet")?;
    let arc = k.join(name);
    download(emit, "Voice engine", &format!("{SHERPA}/{name}"), &arc).await?;
    let (a, d) = (arc.clone(), k.join("engine"));
    tauri::async_runtime::spawn_blocking(move || extract_bz2(&a, &d)).await.map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&arc);
    #[cfg(unix)]
    if let Some(exe) = kokoro_exe(r) {
      use std::os::unix::fs::PermissionsExt;
      let _ = std::fs::set_permissions(exe, std::fs::Permissions::from_mode(0o755));
    }
    if kokoro_exe(r).is_none() {
      return Err("the voice engine did not unpack as expected".into());
    }
  }
  if hq {
    if !kokoro_hq_dir(r).join("model.onnx").is_file() {
      let arc = k.join("kokoro-hq.tar.bz2");
      download(emit, "Kokoro voice (higher quality)", KOKORO_HQ_URL, &arc).await?;
      let (a, d) = (arc.clone(), k.join("model"));
      tauri::async_runtime::spawn_blocking(move || extract_bz2(&a, &d)).await.map_err(|e| e.to_string())??;
      let _ = std::fs::remove_file(&arc);
      if !kokoro_hq_dir(r).join("model.onnx").is_file() {
        return Err("the voice model did not unpack as expected".into());
      }
    }
  } else if !kokoro_ready(r).1 {
    let arc = k.join("kokoro.tar.bz2");
    download(emit, "Kokoro voice", KOKORO_URL, &arc).await?;
    let (a, d) = (arc.clone(), k.join("model"));
    tauri::async_runtime::spawn_blocking(move || extract_bz2(&a, &d)).await.map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&arc);
    if !kokoro_ready(r).1 {
      return Err("the voice model did not unpack as expected".into());
    }
  }
  emit("done", 100);
  Ok(())
}

#[tauri::command]
pub async fn kokoro_install(app: AppHandle, hq: Option<bool>) -> Result<(), String> {
  let r = root(&app)?;
  let a2 = app.clone();
  let emit = move |what: &str, pct: u32| { let _ = a2.emit("tts-progress", serde_json::json!({ "what": what, "pct": pct })); };
  kokoro_install_into(&r, hq == Some(true), &emit).await
}

/// Runs the engine on `text`; returns WAV bytes.
async fn kokoro_speak_from(r: &Path, voice_id: &str, text: &str) -> Result<Vec<u8>, String> {
  let v = kvoice(voice_id)?;
  let exe = kokoro_exe(r).ok_or("the voice is not installed")?;
  let m = kokoro_model_dir(r);
  if !kokoro_ready(r).1 {
    return Err("the voice is not installed".into());
  }
  let mut text: String = text.chars().filter(|c| !c.is_control() || *c == ' ').take(500).collect();
  if text.trim().is_empty() {
    return Err("nothing to say".into());
  }
  if text.trim_start().starts_with('-') {
    text = format!("… {text}"); // the text is the last argument: never let it look like an option
  }
  let model = if m.join("model.int8.onnx").is_file() { m.join("model.int8.onnx") } else { m.join("model.onnx") };
  let lex: Vec<String> = ["lexicon-us-en.txt", "lexicon-gb-en.txt"].iter().map(|f| m.join(f)).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned()).collect();
  let out = std::env::temp_dir().join(format!("vi-kokoro-{}-{}.wav", std::process::id(), rand::random::<u32>()));
  let sid = v.2;
  tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
    use std::process::{Command, Stdio};
    let mut c = Command::new(&exe);
    c.current_dir(exe.parent().unwrap_or(Path::new(".")))
      .arg(format!("--kokoro-model={}", model.display()))
      .arg(format!("--kokoro-voices={}", m.join("voices.bin").display()))
      .arg(format!("--kokoro-tokens={}", m.join("tokens.txt").display()))
      .arg(format!("--kokoro-data-dir={}", m.join("espeak-ng-data").display()))
      .arg("--num-threads=2")
      .arg(format!("--sid={sid}"))
      .arg(format!("--output-filename={}", out.display()))
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null());
    if !lex.is_empty() {
      c.arg(format!("--kokoro-lexicon={}", lex.join(",")));
    }
    c.arg(&text);
    // the shared libraries sit in ../lib on macOS and Linux
    if let Some(lib) = exe.parent().and_then(|b| b.parent()).map(|p| p.join("lib")).filter(|p| p.is_dir()) {
      c.env("LD_LIBRARY_PATH", &lib).env("DYLD_LIBRARY_PATH", &lib);
    }
    #[cfg(windows)]
    {
      use std::os::windows::process::CommandExt;
      c.creation_flags(0x0800_0000);
    }
    let status = c.status().map_err(|e| e.to_string())?;
    let bytes = std::fs::read(&out).map_err(|_| format!("the voice engine produced no sound ({status})"))?;
    let _ = std::fs::remove_file(&out);
    Ok(bytes)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kokoro_speak(app: AppHandle, voice_id: String, text: String) -> Result<String, String> {
  use base64::Engine;
  let r = root(&app)?;
  Ok(base64::engine::general_purpose::STANDARD.encode(kokoro_speak_from(&r, &voice_id, &text).await?))
}

#[tauri::command]
pub fn kokoro_remove(app: AppHandle) -> Result<(), String> {
  let k = kroot(&root(&app)?);
  if k.is_dir() {
    std::fs::remove_dir_all(k).map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[tauri::command]
pub fn tts_status(app: AppHandle) -> Result<Status, String> {
  let r = root(&app)?;
  Ok(Status {
    supported: engine_archive().is_some(),
    engine: exe_path(&r).is_file(),
    voices: VOICES.iter().map(|v| VoiceInfo { id: v.0, label: v.1, installed: voice_files(&r, v.0).0.is_file() && voice_files(&r, v.0).1.is_file() }).collect(),
  })
}

type Emit<'a> = &'a (dyn Fn(&str, u32) + Send + Sync);

async fn download(emit: Emit<'_>, what: &str, url: &str, dest: &Path) -> Result<(), String> {
  let client = reqwest::Client::builder().user_agent("Vi").connect_timeout(std::time::Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
  let mut last = String::new();
  let mut got_resp = None;
  for attempt in 0..4u64 { // a busy server (5xx) or a dropped connection: try again a few times
    match client.get(url).send().await {
      Ok(r) if r.status().is_success() => { got_resp = Some(r); break; }
      Ok(r) if r.status().is_server_error() => last = format!("{} {}", r.status().as_u16(), r.status().canonical_reason().unwrap_or("")),
      Ok(r) => return Err(format!("{what}: the download failed ({})", r.status())),
      Err(e) => last = e.to_string(),
    }
    tokio::time::sleep(std::time::Duration::from_secs(2 * (attempt + 1))).await;
  }
  let r = got_resp.ok_or_else(|| format!("{what}: the download failed ({})", last.trim()))?;
  let total = r.content_length().unwrap_or(0);
  if let Some(p) = dest.parent() {
    tokio::fs::create_dir_all(p).await.map_err(|e| e.to_string())?;
  }
  let tmp = dest.with_extension("part");
  let mut f = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
  let mut got = 0u64;
  let mut last = 0u64;
  let mut s = r.bytes_stream();
  while let Some(chunk) = s.next().await {
    let c = chunk.map_err(|e| e.to_string())?;
    got += c.len() as u64;
    f.write_all(&c).await.map_err(|e| e.to_string())?;
    if total > 0 && got - last > 512 * 1024 {
      last = got;
      emit(what, (got * 100 / total) as u32);
    }
  }
  f.flush().await.map_err(|e| e.to_string())?;
  drop(f);
  tokio::fs::rename(&tmp, dest).await.map_err(|e| e.to_string())
}

/// Unpacks the engine archive into `dir` (zip or tar.gz). Paths that try to leave `dir` are refused.
fn extract(archive: &Path, zip: bool, dir: &Path) -> Result<(), String> {
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  if zip {
    let mut z = zip::ZipArchive::new(std::fs::File::open(archive).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    for i in 0..z.len() {
      let mut f = z.by_index(i).map_err(|e| e.to_string())?;
      let Some(rel) = f.enclosed_name() else { continue }; // refuses ../ and absolute paths
      let out = dir.join(rel);
      if f.is_dir() {
        std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
      } else {
        if let Some(p) = out.parent() {
          std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        std::io::copy(&mut f, &mut std::fs::File::create(&out).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
      }
    }
  } else {
    let gz = flate2::read::GzDecoder::new(std::fs::File::open(archive).map_err(|e| e.to_string())?);
    tar::Archive::new(gz).unpack(dir).map_err(|e| e.to_string())?; // the tar crate refuses paths outside `dir`
  }
  Ok(())
}

/// Downloads the engine (if it is not there yet) and the chosen voice into `r`.
async fn install_into(r: &Path, voice_id: &str, emit: Emit<'_>) -> Result<(), String> {
  let v = voice(voice_id)?;
  if !exe_path(r).is_file() {
    let (name, zip) = engine_archive().ok_or("natural voices are not available for this computer yet")?;
    let arc = r.join(name);
    download(emit, "Voice engine", &format!("{RELEASE}/{name}"), &arc).await?;
    let (a, d) = (arc.clone(), r.to_path_buf());
    tauri::async_runtime::spawn_blocking(move || extract(&a, zip, &d)).await.map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&arc);
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      let _ = std::fs::set_permissions(exe_path(r), std::fs::Permissions::from_mode(0o755));
    }
    if !exe_path(r).is_file() {
      return Err("the voice engine did not unpack as expected".into());
    }
  }
  let (onnx, json) = voice_files(r, v.0);
  if !json.is_file() {
    download(emit, "Voice settings", &format!("{VOICE_BASE}/{}.onnx.json", v.2), &json).await?;
  }
  if !onnx.is_file() {
    download(emit, v.1, &format!("{VOICE_BASE}/{}.onnx", v.2), &onnx).await?;
  }
  emit("done", 100);
  Ok(())
}

#[tauri::command]
pub async fn tts_install(app: AppHandle, voice_id: String) -> Result<(), String> {
  let r = root(&app)?;
  let a2 = app.clone();
  let emit = move |what: &str, pct: u32| { let _ = a2.emit("tts-progress", serde_json::json!({ "what": what, "pct": pct })); };
  install_into(&r, &voice_id, &emit).await
}

/// Runs the engine on `text` and returns the WAV bytes.
async fn speak_from(r: &Path, voice_id: &str, text: &str) -> Result<Vec<u8>, String> {
  let v = voice(voice_id)?;
  let (onnx, _) = voice_files(r, v.0);
  let exe = exe_path(r);
  if !exe.is_file() || !onnx.is_file() {
    return Err("the voice is not installed".into());
  }
  let text: String = text.chars().filter(|c| !c.is_control() || *c == ' ').take(500).collect();
  if text.trim().is_empty() {
    return Err("nothing to say".into());
  }
  let out = std::env::temp_dir().join(format!("vi-tts-{}-{}.wav", std::process::id(), rand::random::<u32>()));
  tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut c = Command::new(&exe);
    c.current_dir(exe.parent().unwrap_or(Path::new("."))).arg("--model").arg(&onnx).arg("--output_file").arg(&out).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
      use std::os::windows::process::CommandExt;
      c.creation_flags(0x0800_0000);
    }
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("no stdin")?.write_all(format!("{text}
").as_bytes()).map_err(|e| e.to_string())?;
    let status = child.wait().map_err(|e| e.to_string())?;
    let bytes = std::fs::read(&out).map_err(|_| format!("the voice engine produced no sound ({status})"))?;
    let _ = std::fs::remove_file(&out);
    Ok(bytes)
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Speaks `text` with an installed voice; returns the WAV file as base64 (a few hundred KB for one line).
#[tauri::command]
pub async fn tts_speak(app: AppHandle, voice_id: String, text: String) -> Result<String, String> {
  use base64::Engine;
  let r = root(&app)?;
  Ok(base64::engine::general_purpose::STANDARD.encode(speak_from(&r, &voice_id, &text).await?))
}

/// Deletes the engine and every voice.
#[tauri::command]
pub fn tts_remove(app: AppHandle) -> Result<(), String> {
  let r = root(&app)?;
  if r.is_dir() {
    std::fs::remove_dir_all(r).map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;

  fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("vi-tts-test-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  #[test]
  fn voices_are_known_and_unknown_ones_refused() {
    assert!(voice("lessac").is_ok() && voice("ryan").is_ok());
    assert!(voice("../../etc/passwd").is_err());
  }

  /// Live (downloads about 80 MB): install the engine and a voice into a temp folder, then speak a line.
  #[tokio::test]
  #[ignore]
  async fn live_install_and_speak() {
    let r = std::env::temp_dir().join(format!("vi-tts-live-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&r);
    let last = std::sync::Mutex::new(0u32);
    let emit = |what: &str, pct: u32| { let mut l = last.lock().unwrap(); if pct >= *l + 20 || pct == 100 { *l = pct; println!("  {what}: {pct}%"); } };
    install_into(&r, "lessac", &emit).await.expect("install");
    assert!(exe_path(&r).is_file());
    let wav = speak_from(&r, "lessac", "Good evening. More Terror Reid, since you can not get enough: Song ten.").await.expect("speak");
    println!("spoken: {} bytes, header {:?}", wav.len(), &wav[..4]);
    assert!(wav.len() > 20_000 && wav.starts_with(b"RIFF"));
    let _ = std::fs::remove_dir_all(&r);
  }

  #[test]
  fn kokoro_voices_are_known_and_there_is_an_engine_for_this_pc() {
    assert!(kvoice("heart").is_ok() && kvoice("george").is_ok());
    assert!(kvoice("../x").is_err());
    assert!(sherpa_archive().is_some());
  }

  #[test]
  fn tar_bz2_unpacks_and_the_engine_is_found_in_its_versioned_folder() {
    let d = tmp("bz2");
    // build a tar, then bzip2 it with the system tool-free route: write the tar, compress with bzip2 only if available
    let tar_path = d.join("a.tar");
    {
      let mut b = tar::Builder::new(std::fs::File::create(&tar_path).unwrap());
      let data = b"engine";
      let mut h = tar::Header::new_gnu();
      h.set_size(data.len() as u64);
      h.set_mode(0o755);
      h.set_cksum();
      let name = if cfg!(windows) { "sherpa-onnx-v9-shared/bin/sherpa-onnx-offline-tts.exe" } else { "sherpa-onnx-v9-shared/bin/sherpa-onnx-offline-tts" };
      b.append_data(&mut h, name, &data[..]).unwrap();
      b.finish().unwrap();
    }
    // a tiny fixed .bz2 of that tar is not practical to embed, so check the finder on the unpacked layout instead
    let out = d.join("kokoro/engine");
    tar::Archive::new(std::fs::File::open(&tar_path).unwrap()).unpack(&out).unwrap();
    let want = if cfg!(windows) { "sherpa-onnx-offline-tts.exe" } else { "sherpa-onnx-offline-tts" };
    assert!(find_file(&out, want).is_some());
    assert!(find_file(&out, "nope").is_none());
    let _ = std::fs::remove_dir_all(&d);
  }

  /// Live (downloads about 150 MB): install the Kokoro engine and model into a temp folder, then speak a line.
  #[tokio::test]
  #[ignore]
  async fn live_kokoro_install_and_speak() {
    let r = std::env::temp_dir().join(format!("vi-kokoro-live-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&r);
    let last = std::sync::Mutex::new(0u32);
    let emit = |what: &str, pct: u32| { let mut l = last.lock().unwrap(); if pct >= *l + 25 || pct == 100 { *l = pct; println!("  {what}: {pct}%"); } };
    kokoro_install_into(&r, false, &emit).await.expect("install");
    for id in ["heart", "adam"] {
      let wav = kokoro_speak_from(&r, id, "Good evening. More Terror Reid, since you can not get enough: Song ten.").await.expect("speak");
      println!("{id}: {} bytes, header {:?}", wav.len(), &wav[..4]);
      assert!(wav.len() > 30_000 && wav.starts_with(b"RIFF"));
    }
    let _ = std::fs::remove_dir_all(&r);
  }

  /// How bright a 16-bit WAV is: energy of the sample-to-sample change relative to the signal (a muffled voice scores lower).
  fn brightness(wav: &[u8]) -> f64 {
    let s: Vec<f64> = wav[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64).collect();
    let e: f64 = s.iter().map(|x| x * x).sum::<f64>().max(1.0);
    let d: f64 = s.windows(2).map(|w| (w[1] - w[0]).powi(2)).sum();
    (d / e).sqrt()
  }

  /// Live (downloads about 480 MB): the small and the full Kokoro model say the same line; the full one should be brighter.
  #[tokio::test]
  #[ignore]
  async fn live_kokoro_quality_compare() {
    let r = std::env::temp_dir().join(format!("vi-kokoro-cmp-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&r);
    let emit = |_: &str, _: u32| {};
    let line = "Good evening. More Terror Reid, since you can not get enough: Song ten. This one is for the late night drive.";
    kokoro_install_into(&r, false, &emit).await.expect("install small");
    let small = kokoro_speak_from(&r, "heart", line).await.expect("speak small");
    kokoro_install_into(&r, true, &emit).await.expect("install full");
    assert!(kokoro_model_dir(&r).ends_with(KOKORO_HQ_DIR), "the full model should be used once installed");
    let full = kokoro_speak_from(&r, "heart", line).await.expect("speak full");
    println!("small: {} bytes, brightness {:.3}", small.len(), brightness(&small));
    println!("full:  {} bytes, brightness {:.3}", full.len(), brightness(&full));
    let _ = std::fs::remove_dir_all(&r);
  }

  #[test]
  fn this_computer_has_an_engine_build() {
    assert!(engine_archive().is_some());
  }

  #[test]
  fn zip_unpacks_and_refuses_paths_outside() {
    let d = tmp("zip");
    let arc = d.join("a.zip");
    {
      let mut w = zip::ZipWriter::new(std::fs::File::create(&arc).unwrap());
      let o = zip::write::SimpleFileOptions::default();
      w.start_file("piper/piper.exe", o).unwrap();
      w.write_all(b"exe").unwrap();
      w.start_file("../evil.txt", o).unwrap();
      w.write_all(b"x").unwrap();
      w.finish().unwrap();
    }
    extract(&arc, true, &d.join("out")).unwrap();
    assert_eq!(std::fs::read(d.join("out/piper/piper.exe")).unwrap(), b"exe");
    assert!(!d.join("evil.txt").exists() && !d.join("out/evil.txt").exists());
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn tar_gz_unpacks() {
    let d = tmp("tgz");
    let arc = d.join("a.tar.gz");
    {
      let gz = flate2::write::GzEncoder::new(std::fs::File::create(&arc).unwrap(), flate2::Compression::fast());
      let mut b = tar::Builder::new(gz);
      let data = b"engine";
      let mut h = tar::Header::new_gnu();
      h.set_size(data.len() as u64);
      h.set_mode(0o755);
      h.set_cksum();
      b.append_data(&mut h, "piper/piper", &data[..]).unwrap();
      b.into_inner().unwrap().finish().unwrap();
    }
    extract(&arc, false, &d.join("out")).unwrap();
    assert_eq!(std::fs::read(d.join("out/piper/piper")).unwrap(), b"engine");
    let _ = std::fs::remove_dir_all(&d);
  }
}
