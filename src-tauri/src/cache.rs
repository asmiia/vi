//! Settings → Audio → Cache: cover images and resolved stream URLs.
use tauri::{Manager, State};

fn art_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
  Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join("art"))
}

#[tauri::command]
pub fn cache_size(app: tauri::AppHandle) -> Result<u64, String> {
  let d = art_dir(&app)?;
  let covers: u64 = std::fs::read_dir(d).map(|r| r.flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()).unwrap_or(0);
  Ok(covers + crate::audiocache::dir(&app).map(|d| crate::audiocache::size(&d)).unwrap_or(0))
}

#[tauri::command]
pub fn cache_clear(app: tauri::AppHandle, media: State<'_, crate::media::Media>) -> Result<u64, String> {
  let d = art_dir(&app)?;
  let mut freed = 0;
  for e in std::fs::read_dir(&d).map_err(|e| e.to_string())?.flatten() {
    if let Ok(m) = e.metadata() {
      if m.is_file() && std::fs::remove_file(e.path()).is_ok() {
        freed += m.len();
      }
    }
  }
  media.clear_streams();
  if let Some(d) = crate::audiocache::dir(&app) {
    freed += crate::audiocache::clear(&d);
  }
  Ok(freed)
}
