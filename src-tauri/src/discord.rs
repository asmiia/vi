

use std::sync::Mutex;

#[derive(Default)]
pub struct Discord(Mutex<Inner>);

#[cfg(windows)]
#[derive(Default)]
struct Inner { id: String, conns: Vec<(u8, std::fs::File)> }
#[cfg(not(windows))]
#[derive(Default)]
struct Inner(Option<(String, discord_rich_presence::DiscordIpcClient)>);

#[cfg(windows)]
mod win {
  use serde_json::{json, Value};
  use std::{fs::{File, OpenOptions}, io::{Read, Write}, os::windows::fs::OpenOptionsExt};

  fn send(f: &mut File, op: u32, v: &Value) -> std::io::Result<Value> {
    let body = v.to_string();
    let mut buf = Vec::with_capacity(8 + body.len());
    buf.extend_from_slice(&op.to_le_bytes());
    buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
    buf.extend_from_slice(body.as_bytes());
    f.write_all(&buf)?;
    let mut head = [0u8; 8];
    f.read_exact(&mut head)?;
    let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
    let mut body = vec![0u8; len.min(1 << 20)];
    f.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body).unwrap_or(Value::Null))
  }

  pub fn open(i: u8, client_id: &str) -> Option<File> {
    let mut f = OpenOptions::new().access_mode(0x3).open(format!(r"\\?\pipe\discord-ipc-{i}")).ok()?;
    let r = send(&mut f, 0, &json!({ "v": 1, "client_id": client_id })).ok()?;
    if r.get("evt").and_then(|e| e.as_str()) == Some("READY") { Some(f) } else { None }
  }

  pub fn set(f: &mut File, activity: &Value) -> bool {
    let r = send(f, 1, &json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity }, "nonce": format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)) }));
    r.is_ok()
  }
}

#[tauri::command]
pub async fn discord_set(app: tauri::AppHandle, client_id: String, title: String, artist: String, album: String, art: String, start_ms: i64, end_ms: i64) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    use tauri::Manager;
    let d = app.state::<Discord>();
    let mut g = d.0.lock().map_err(|e| e.to_string())?;
    let clip = |s: &str| -> String { let s = s.trim(); if s.chars().count() < 2 { format!("{s}  ") } else { s.chars().take(128).collect() } };
    let (t, a, al) = (clip(&title), clip(&artist), clip(&album));
    #[cfg(windows)]
    {
      let mut assets = serde_json::Map::new();
      if art.starts_with("https://") && art.len() <= 256 { assets.insert("large_image".into(), art.clone().into()); }
      if !album.trim().is_empty() { assets.insert("large_text".into(), al.into()); }
      let mut ts = serde_json::json!({ "start": start_ms });
      if end_ms > start_ms { ts["end"] = end_ms.into(); }
      let act = serde_json::json!({ "type": 2, "details": t, "state": a, "assets": assets, "timestamps": ts });
      if g.id != client_id { g.conns.clear(); g.id = client_id.clone(); }
      for i in 0..10u8 {
        if !g.conns.iter().any(|(n, _)| *n == i) { if let Some(f) = win::open(i, &client_id) { g.conns.push((i, f)); } }
      }
      g.conns.retain_mut(|(_, f)| win::set(f, &act));
      if g.conns.is_empty() { Err("Discord isn't running".into()) } else { Ok(()) }
    }
    #[cfg(not(windows))]
    {
      use discord_rich_presence::{activity::{Activity, ActivityType, Assets, Timestamps}, DiscordIpc, DiscordIpcClient};
      if g.0.as_ref().is_some_and(|(id, _)| *id != client_id) { g.0.take(); }
      let mut assets = Assets::new();
      if art.starts_with("https://") && art.len() <= 256 { assets = assets.large_image(&art); }
      if !album.trim().is_empty() { assets = assets.large_text(&al); }
      let mut ts = Timestamps::new().start(start_ms);
      if end_ms > start_ms { ts = ts.end(end_ms); }
      let act = Activity::new().activity_type(ActivityType::Listening).details(&t).state(&a).assets(assets).timestamps(ts);
      for _ in 0..2 {
        if g.0.is_none() {
          let mut c = DiscordIpcClient::new(&client_id);
          c.connect().map_err(|_| "Discord isn't running".to_string())?;
          g.0 = Some((client_id.clone(), c));
        }
        if g.0.as_mut().unwrap().1.set_activity(act.clone()).is_ok() { return Ok(()); }
        g.0.take();
      }
      Err("Discord isn't running".into())
    }
  }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn discord_clear(app: tauri::AppHandle) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    use tauri::Manager;
    let d = app.state::<Discord>();
    let mut g = d.0.lock().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    { g.conns.retain_mut(|(_, f)| win::set(f, &serde_json::Value::Null)); }
    #[cfg(not(windows))]
    { use discord_rich_presence::DiscordIpc; if let Some((_, c)) = g.0.as_mut() { let _ = c.clear_activity(); } }
    Ok(())
  }).await.map_err(|e| e.to_string())?
}
