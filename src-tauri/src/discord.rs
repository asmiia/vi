//! Discord Rich Presence ("Listening to …") over Discord's local IPC pipe.
use discord_rich_presence::{activity::{ActivityType, Activity, Assets, Timestamps}, DiscordIpc, DiscordIpcClient};
use std::sync::Mutex;

#[derive(Default)]
pub struct Discord(Mutex<Option<(String, DiscordIpcClient)>>);

/// Show a track. `start_ms`/`end_ms` are unix epoch millis (Discord draws the progress bar from them);
/// `end_ms` = 0 means unknown length. Reconnects by itself if Discord was started after Vi.
#[tauri::command]
pub async fn discord_set(app: tauri::AppHandle, client_id: String, title: String, artist: String, album: String, art: String, start_ms: i64, end_ms: i64) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    use tauri::Manager;
    let d = app.state::<Discord>();
    let mut g = d.0.lock().map_err(|e| e.to_string())?;
    if g.as_ref().is_some_and(|(id, _)| *id != client_id) { g.take(); }
    let clip = |s: &str| -> String { let s = s.trim(); if s.chars().count() < 2 { format!("{s}  ") } else { s.chars().take(128).collect() } }; // Discord needs 2-128 chars
    let (t, a, al) = (clip(&title), clip(&artist), clip(&album));
    let mut assets = Assets::new();
    if art.starts_with("https://") { assets = assets.large_image(&art); }
    if !album.trim().is_empty() { assets = assets.large_text(&al); }
    let mut ts = Timestamps::new().start(start_ms);
    if end_ms > start_ms { ts = ts.end(end_ms); }
    let act = Activity::new().activity_type(ActivityType::Listening).details(&t).state(&a).assets(assets).timestamps(ts);
    for _ in 0..2 {
      if g.is_none() {
        let mut c = DiscordIpcClient::new(&client_id);
        c.connect().map_err(|_| "Discord isn't running".to_string())?;
        *g = Some((client_id.clone(), c));
      }
      if g.as_mut().unwrap().1.set_activity(act.clone()).is_ok() { return Ok(()); }
      g.take(); // pipe died (Discord restarted): reconnect once
    }
    Err("Discord isn't running".into())
  }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn discord_clear(app: tauri::AppHandle) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    use tauri::Manager;
    let d = app.state::<Discord>();
    if let Some((_, c)) = d.0.lock().map_err(|e| e.to_string())?.as_mut() { let _ = c.clear_activity(); }
    Ok(())
  }).await.map_err(|e| e.to_string())?
}
