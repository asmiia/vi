
use serde_json::json;

#[cfg(windows)]
mod dl {
  use std::sync::Mutex;
  use windows::{Devices::{Enumeration::DeviceInformation, Lights::LampArray}, UI::Color};

  struct Lamps(Vec<LampArray>);
  unsafe impl Send for Lamps {}
  static LAMPS: Mutex<Option<Lamps>> = Mutex::new(None);

  pub fn set(r: u8, g: u8, b: u8) -> Result<usize, String> {
    let mut g_lamps = LAMPS.lock().map_err(|e| e.to_string())?;
    if g_lamps.is_none() {
      let sel = LampArray::GetDeviceSelector().map_err(|e| e.to_string())?;
      let found = DeviceInformation::FindAllAsyncAqsFilter(&sel).map_err(|e| e.to_string())?.get().map_err(|e| e.to_string())?;
      let mut v = Vec::new();
      for d in found {
        if let Ok(id) = d.Id() { if let Ok(op) = LampArray::FromIdAsync(&id) { if let Ok(l) = op.get() { v.push(l) } } }
      }
      *g_lamps = Some(Lamps(v));
    }
    let list = &g_lamps.as_ref().unwrap().0;
    for l in list { let _ = l.SetIsEnabled(true); let _ = l.SetColor(Color { A: 255, R: r, G: g, B: b }); }
    Ok(list.len())
  }
  pub fn info() -> Vec<String> {
    let g = LAMPS.lock().ok();
    let Some(Some(l)) = g.as_deref() else { return vec![] };
    l.0.iter().map(|a| format!("kind {:?}, {} lamps, available {}, enabled {}", a.LampArrayKind().ok(), a.LampCount().unwrap_or(0), a.IsAvailable().unwrap_or(false), a.IsEnabled().unwrap_or(false))).collect()
  }

  pub fn release() { if let Ok(mut g) = LAMPS.lock() { *g = None } }
}

#[tauri::command]
pub async fn rgb_set(r: u8, g: u8, b: u8) -> Result<usize, String> {
  #[cfg(windows)] { tokio::task::spawn_blocking(move || dl::set(r, g, b)).await.map_err(|e| e.to_string())? }
  #[cfg(not(windows))] { let _ = (r, g, b); Ok(0) }
}

#[tauri::command]
pub fn rgb_release() { #[cfg(windows)] dl::release() }

#[tauri::command]
pub async fn rgb_wled(host: String, r: u8, g: u8, b: u8) -> Result<(), String> {
  let url = format!("http://{}/json/state", host.trim().trim_start_matches("http://").trim_end_matches('/'));
  reqwest::Client::new().post(url).timeout(std::time::Duration::from_secs(2))
    .json(&json!({ "on": true, "transition": 0, "seg": [{ "col": [[r, g, b]] }] }))
    .send().await.map_err(|e| e.to_string())?;
  Ok(())
}

#[tauri::command]
pub fn rgb_info() -> Vec<String> { #[cfg(windows)] { dl::info() } #[cfg(not(windows))] { vec![] } }

static CHROMA: tokio::sync::Mutex<Option<(String, std::time::Instant)>> = tokio::sync::Mutex::const_new(None);
const CHROMA_DEVICES: [&str; 5] = ["keyboard", "mouse", "mousepad", "headset", "keypad"];

#[tauri::command]
pub async fn rgb_chroma(r: u8, g: u8, b: u8) -> Result<usize, String> {
  let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(2)).build().map_err(|e| e.to_string())?;
  let mut g_s = CHROMA.lock().await;
  if g_s.is_none() {
    let body = json!({ "title": "Vi", "description": "Music player lighting", "author": { "name": "Vi", "contact": "https://github.com/asmiia/vi" },
      "device_supported": ["keyboard", "mouse", "headset", "mousepad", "keypad", "chromalink"], "category": "application" });
    let v: serde_json::Value = c.post("http://localhost:54235/razer/chromasdk").json(&body).send().await.map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let uri = v["uri"].as_str().ok_or("Chroma gave no session")?.to_string();
    *g_s = Some((uri, std::time::Instant::now()));
  }
  let uri = g_s.as_ref().unwrap().0.clone();
  if g_s.as_ref().unwrap().1.elapsed().as_secs() >= 8 {

    if c.put(format!("{uri}/heartbeat")).send().await.is_err() { *g_s = None; return Err("Chroma went away".into()); }
    g_s.as_mut().unwrap().1 = std::time::Instant::now();
  }
  let color = r as u32 | (g as u32) << 8 | (b as u32) << 16;
  let body = json!({ "effect": "CHROMA_STATIC", "param": { "color": color } });
  let mut ok = 0;
  for d in CHROMA_DEVICES {
    if let Ok(resp) = c.put(format!("{uri}/{d}")).json(&body).send().await {
      if resp.json::<serde_json::Value>().await.map(|v| v["result"].as_i64() == Some(0)).unwrap_or(false) { ok += 1 }
    }
  }
  if ok == 0 { *g_s = None }
  Ok(ok)
}

#[tauri::command]
pub async fn rgb_chroma_release() {
  if let Some((uri, _)) = CHROMA.lock().await.take() { let _ = reqwest::Client::new().delete(uri).send().await; }
}

type Orgb = (openrgb::OpenRGB<tokio::net::TcpStream>, Vec<usize>);
static OPENRGB: tokio::sync::Mutex<Option<Orgb>> = tokio::sync::Mutex::const_new(None);
static ORGB_RETRY: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

#[tauri::command]
pub async fn rgb_openrgb(host: String, r: u8, g: u8, b: u8) -> Result<usize, String> {
  let mut g_s = OPENRGB.lock().await;
  if g_s.is_none() {
    if ORGB_RETRY.lock().unwrap().is_some_and(|t| t > std::time::Instant::now()) { return Ok(0); }
    let addr = if host.trim().is_empty() { "localhost:6742".to_string() } else if host.contains(':') { host.trim().to_string() } else { format!("{}:6742", host.trim()) };
    let (h, p) = addr.rsplit_once(':').unwrap();
    let p: u16 = p.parse().unwrap_or(6742);
    let connect = async {
      let c = openrgb::OpenRGB::connect_to((h, p)).await.map_err(|e| e.to_string())?;
      let _ = c.set_name("Vi").await;
      let n = c.get_controller_count().await.map_err(|e| e.to_string())?;
      let mut leds = Vec::new();
      for i in 0..n {
        let ctl = c.get_controller(i).await.map_err(|e| e.to_string())?;
        let _ = c.set_custom_mode(i).await;
        leds.push(ctl.leds.len());
      }
      Ok::<Orgb, String>((c, leds))
    };
    match tokio::time::timeout(std::time::Duration::from_secs(3), connect).await {
      Ok(Ok(v)) => *g_s = Some(v),
      other => { *ORGB_RETRY.lock().unwrap() = Some(std::time::Instant::now() + std::time::Duration::from_secs(5)); return Err(match other { Ok(Err(e)) => e, _ => "OpenRGB did not answer".into() }); }
    }
  }
  let (c, leds) = g_s.as_ref().unwrap();
  let mut ok = 0;
  for (i, n) in leds.iter().enumerate() {
    if *n == 0 { continue }
    if c.update_leds(i as u32, vec![openrgb::data::Color { r, g, b }; *n]).await.is_ok() { ok += 1 }
  }
  if ok == 0 && !leds.is_empty() { *g_s = None }
  Ok(ok)
}

#[tauri::command]
pub async fn rgb_openrgb_release() { *OPENRGB.lock().await = None; }
