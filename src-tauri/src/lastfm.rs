
use std::collections::BTreeMap;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub async fn lastfm_call(mut params: BTreeMap<String, String>, secret: String, post: bool) -> Result<String, String> {
  let mut raw = String::new();
  for (k, v) in &params { raw.push_str(k); raw.push_str(v); }
  raw.push_str(&secret);
  params.insert("api_sig".into(), format!("{:x}", md5::compute(raw)));
  params.insert("format".into(), "json".into());
  let c = reqwest::Client::new();
  let url = "https://ws.audioscrobbler.com/2.0/";
  let r = if post { c.post(url).form(&params) } else { c.get(url).query(&params) };
  r.send().await.map_err(|e| e.to_string())?.text().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lastfm_open(app: AppHandle, url: String) -> Result<(), String> {
  if !url.starts_with("https://www.last.fm/") { return Err("bad url".into()); }
  app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}
