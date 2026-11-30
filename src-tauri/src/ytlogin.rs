//! Signing in to YouTube. Two ways, both end in one cookie file (`yt-cookies.txt` in the app data folder) that yt-dlp reads:
//!  - "Sign in with Google": a small window with Google's own sign-in page. Vi never sees the password: it only reads the
//!    cookies the page sets once you are in.
//!  - "Use my browser": copies the YouTube login from a browser you are already signed in with (through yt-dlp).

use std::{
  path::{Path, PathBuf},
  sync::Mutex,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

static JAR: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn set_jar(p: PathBuf) {
  *JAR.lock().unwrap() = Some(p);
}

/// The cookie file, if you have signed in.
pub fn jar() -> Option<PathBuf> {
  JAR.lock().ok()?.clone().filter(|p| has_login(&std::fs::read_to_string(p).unwrap_or_default()))
}

/// Does this Netscape cookie text hold a Google login (not just anonymous cookies)?
pub fn has_login(text: &str) -> bool {
  text.lines().any(|l| {
    let f: Vec<&str> = l.split('\t').collect();
    f.len() >= 7 && matches!(f[5], "SAPISID" | "__Secure-3PSID" | "SID") && !f[6].trim().is_empty()
  })
}

/// A private copy of the cookie file for one yt-dlp run (yt-dlp writes cookies back when it exits, and two runs at once
/// must not write the same file).
pub fn temp_copy() -> Option<PathBuf> {
  static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
  let j = jar()?;
  let t = j.with_extension(format!("{}.{}.tmp", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
  std::fs::copy(&j, &t).ok().map(|_| t)
}

fn netscape(cookies: &[tauri::webview::Cookie<'static>]) -> String {
  let mut out = String::from("# Netscape HTTP Cookie File\n");
  for c in cookies {
    let Some(domain) = c.domain() else { continue };
    if !(domain.contains("youtube.com") || domain.contains("google.com") || domain.contains("googlevideo.com")) {
      continue;
    }
    let expires = match c.expires() {
      Some(tauri::webview::cookie::Expiration::DateTime(t)) => t.unix_timestamp().max(0),
      _ => 0, // session cookie
    };
    out.push_str(&format!(
      "{}{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
      if c.http_only().unwrap_or(false) { "#HttpOnly_" } else { "" },
      domain,
      if domain.starts_with('.') { "TRUE" } else { "FALSE" },
      c.path().unwrap_or("/"),
      if c.secure().unwrap_or(false) { "TRUE" } else { "FALSE" },
      expires,
      c.name(),
      c.value()
    ));
  }
  out
}

fn profile_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
  app.path().app_data_dir().ok().map(|d| d.join("ytlogin-profile"))
}

/// Opens Google's sign-in page in its own window (its own browser profile, so it never mixes with Vi's page).
#[tauri::command]
pub async fn yt_signin_open(app: tauri::AppHandle) -> Result<(), String> {
  if let Some(w) = app.get_webview_window("ytlogin") {
    let _ = w.set_focus();
    return Ok(());
  }
  let url = "https://accounts.google.com/ServiceLogin?service=youtube&hl=en&continue=https%3A%2F%2Fwww.youtube.com%2F";
  let mut b = WebviewWindowBuilder::new(&app, "ytlogin", WebviewUrl::External(url.parse::<tauri::Url>().map_err(|e| e.to_string())?))
    .title("Sign in to YouTube")
    .inner_size(520.0, 720.0)
    .center();
  if let Some(d) = profile_dir(&app) {
    b = b.data_directory(d);
  }
  b.build().map_err(|e| e.to_string())?;
  Ok(())
}

/// Called every couple of seconds while the window is open. When the login cookies are there it saves them, closes the
/// window and returns true. Err = the window was closed without signing in.
#[tauri::command]
pub async fn yt_signin_poll(app: tauri::AppHandle) -> Result<bool, String> {
  let Some(w) = app.get_webview_window("ytlogin") else { return Err("closed".into()) };
  // reading cookies must not happen on the main thread (it deadlocks on Windows)
  let w2 = w.clone();
  let cookies = tauri::async_runtime::spawn_blocking(move || w2.cookies()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
  let text = netscape(&cookies);
  if !has_login(&text) {
    return Ok(false);
  }
  let Some(j) = JAR.lock().unwrap().clone() else { return Err("no place to save the login".into()) };
  if let Some(dir) = j.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  std::fs::write(&j, text).map_err(|e| e.to_string())?;
  let _ = w.close();
  Ok(true)
}

#[tauri::command]
pub fn yt_signin_cancel(app: tauri::AppHandle) {
  if let Some(w) = app.get_webview_window("ytlogin") {
    let _ = w.close();
  }
}

#[tauri::command]
pub fn yt_signin_status() -> bool {
  jar().is_some()
}

#[tauri::command]
pub fn yt_signout(app: tauri::AppHandle) {
  if let Some(j) = JAR.lock().unwrap().clone() {
    let _ = std::fs::remove_file(j);
  }
  if let Some(d) = profile_dir(&app) {
    let _ = std::fs::remove_dir_all(d); // forget the Google session in the sign-in window too
  }
}

/// Shared by the "use my browser" button: asks yt-dlp to copy the YouTube login of `browser` into the cookie file.
pub fn export_args(browser: &str, jar: &Path) -> Vec<String> {
  vec!["--no-config".into(), "--cookies-from-browser".into(), browser.into(), "--cookies".into(), jar.to_string_lossy().into(), "--skip-download".into(), "--no-warnings".into(), "-q".into(), "https://www.youtube.com/watch?v=dQw4w9WgXcQ".into()]
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_real_logins_count() {
    assert!(!has_login("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tVISITOR_INFO1_LIVE\tabc\n"));
    assert!(has_login("# Netscape HTTP Cookie File\n.google.com\tTRUE\t/\tTRUE\t1900000000\tSAPISID\tabc/def\n"));
    assert!(has_login("#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1900000000\t__Secure-3PSID\txyz\n"));
    assert!(!has_login(".google.com\tTRUE\t/\tTRUE\t0\tSID\t\n"));
  }
}
