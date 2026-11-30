//! User plugins: every folder in `<app data>/plugins/` with a manifest.json + index.js (+ optional style.css).
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf};
use tauri::Manager;

#[derive(Serialize)]
pub struct Plugin { id: String, manifest: serde_json::Value, js: String, css: String }

fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("plugins");
  std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
  Ok(d)
}

#[tauri::command]
pub fn plugins_list(app: tauri::AppHandle) -> Result<Vec<Plugin>, String> {
  let mut out = vec![];
  for e in std::fs::read_dir(dir(&app)?).map_err(|e| e.to_string())?.flatten() {
    let p = e.path();
    if !p.is_dir() { continue }
    let id = e.file_name().to_string_lossy().to_string();
    let manifest = std::fs::read_to_string(p.join("manifest.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(serde_json::json!({}));
    out.push(Plugin {
      id, manifest,
      js: std::fs::read_to_string(p.join("index.js")).unwrap_or_default(),
      css: std::fs::read_to_string(p.join("style.css")).unwrap_or_default(),
    });
  }
  out.sort_by(|a, b| a.id.cmp(&b.id));
  Ok(out)
}

/// Opens the plugins folder in the file manager.
#[tauri::command]
pub fn plugins_open(app: tauri::AppHandle) -> Result<String, String> {
  use tauri_plugin_opener::OpenerExt;
  let d = dir(&app)?;
  app.opener().open_path(d.to_string_lossy().to_string(), None::<&str>).map_err(|e| e.to_string())?;
  Ok(d.to_string_lossy().to_string())
}

#[derive(Deserialize)]
pub struct FetchReq {
  url: String,
  method: Option<String>,
  headers: Option<HashMap<String, String>>,
  body: Option<String>,
  /// Hosts this request may reach (a host matches itself and its subdomains). "*" = any public host.
  allow: Vec<String>,
}
#[derive(Serialize)]
pub struct FetchRes { status: u16, text: String }

fn host_ok(host: &str, allow: &[String]) -> bool {
  allow.iter().any(|a| a == "*" || host == a || host.ends_with(&format!(".{a}")))
}

/// Loopback, LAN, link-local, CGNAT: a plugin must never reach services on this PC or the local network.
fn private_ip(ip: std::net::IpAddr) -> bool {
  match ip {
    std::net::IpAddr::V4(a) => a.is_loopback() || a.is_private() || a.is_link_local() || a.is_unspecified() || a.is_broadcast() || (a.octets()[0] == 100 && (a.octets()[1] & 0xC0) == 64),
    std::net::IpAddr::V6(a) => a.is_loopback() || a.is_unspecified() || (a.segments()[0] & 0xfe00) == 0xfc00 || (a.segments()[0] & 0xffc0) == 0xfe80,
  }
}

/// CORS-free HTTP(S) for plugins. Only to hosts the plugin is allowed to reach, never to private addresses
/// (the address is resolved once, checked and pinned, so DNS tricks can't swap it), redirects only to allowed hosts. Responses are capped at 8 MB.
#[tauri::command]
pub async fn plugin_fetch(req: FetchReq) -> Result<FetchRes, String> {
  let u = reqwest::Url::parse(&req.url).map_err(|e| e.to_string())?;
  if !matches!(u.scheme(), "http" | "https") { return Err("only http(s) urls".into()) }
  let host = u.host_str().ok_or("no host")?.to_lowercase();
  if !host_ok(&host, &req.allow) { return Err(format!("this plugin may not contact {host} (declare it as network:{host} in manifest.json)")) }
  let port = u.port_or_known_default().unwrap_or(443);
  let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), port)).await.map_err(|e| e.to_string())?.collect();
  if addrs.is_empty() || addrs.iter().any(|a| private_ip(a.ip())) { return Err("that address is not reachable from plugins".into()) }
  let allow = req.allow.clone();
  let c = reqwest::Client::builder()
    .timeout(std::time::Duration::from_secs(20))
    .user_agent("Vi-plugin")
    .resolve(&host, addrs[0])
    .redirect(reqwest::redirect::Policy::custom(move |a| {
      if a.previous().len() > 3 || !host_ok(&a.url().host_str().unwrap_or("").to_lowercase(), &allow) { a.stop() } else { a.follow() }
    }))
    .build()
    .map_err(|e| e.to_string())?;
  let m = reqwest::Method::from_bytes(req.method.unwrap_or("GET".into()).to_uppercase().as_bytes()).map_err(|e| e.to_string())?;
  let mut r = c.request(m, u);
  for (k, v) in req.headers.unwrap_or_default() { r = r.header(k, v) }
  if let Some(b) = req.body { r = r.body(b) }
  let res = r.send().await.map_err(|e| e.to_string())?;
  let status = res.status().as_u16();
  let bytes = res.bytes().await.map_err(|e| e.to_string())?;
  if bytes.len() > 8 << 20 { return Err("response too large".into()) }
  Ok(FetchRes { status, text: String::from_utf8_lossy(&bytes).into_owned() })
}

fn safe_id(id: &str) -> Result<(), String> {
  if id.len() >= 2 && id.len() <= 48 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { Ok(()) } else { Err("bad plugin id".into()) }
}

/// Writes (or replaces) a plugin folder.
#[tauri::command]
pub fn plugin_install(app: tauri::AppHandle, id: String, manifest: String, js: String, css: String) -> Result<(), String> {
  safe_id(&id)?;
  serde_json::from_str::<serde_json::Value>(&manifest).map_err(|_| "manifest.json is not valid JSON".to_string())?;
  let d = dir(&app)?.join(&id);
  std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
  std::fs::write(d.join("manifest.json"), manifest).map_err(|e| e.to_string())?;
  std::fs::write(d.join("index.js"), js).map_err(|e| e.to_string())?;
  if css.is_empty() { let _ = std::fs::remove_file(d.join("style.css")); } else { std::fs::write(d.join("style.css"), css).map_err(|e| e.to_string())?; }
  Ok(())
}

#[tauri::command]
pub fn plugin_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
  safe_id(&id)?;
  let d = dir(&app)?.join(&id);
  if d.is_dir() { std::fs::remove_dir_all(d).map_err(|e| e.to_string())?; }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn allowlist_matches_host_and_subdomains_only() {
    let a = vec!["example.com".to_string()];
    assert!(host_ok("example.com", &a));
    assert!(host_ok("api.example.com", &a));
    assert!(!host_ok("evilexample.com", &a));
    assert!(!host_ok("example.com.evil.net", &a));
    assert!(host_ok("anything.org", &["*".to_string()]));
    assert!(!host_ok("example.com", &[]));
  }

  #[test]
  fn private_addresses_are_blocked() {
    for ip in ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1"] {
      assert!(private_ip(ip.parse().unwrap()), "{ip} should be blocked");
    }
    for ip in ["8.8.8.8", "103.251.26.244", "2606:4700::1111"] {
      assert!(!private_ip(ip.parse().unwrap()), "{ip} should be allowed");
    }
  }

  #[tokio::test]
  async fn fetch_refuses_unlisted_and_local_hosts() {
    let req = |url: &str, allow: &[&str]| FetchReq { url: url.into(), method: None, headers: None, body: None, allow: allow.iter().map(|s| s.to_string()).collect() };
    assert!(plugin_fetch(req("https://example.com/", &[])).await.is_err());
    assert!(plugin_fetch(req("https://other.com/", &["example.com"])).await.is_err());
    assert!(plugin_fetch(req("http://127.0.0.1:8888/", &["127.0.0.1"])).await.is_err());
    assert!(plugin_fetch(req("http://localhost:1420/", &["localhost"])).await.is_err());
    assert!(plugin_fetch(req("file:///c:/windows/win.ini", &["*"])).await.is_err());
  }
}
