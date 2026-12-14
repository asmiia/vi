

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{Rng, distributions::Alphanumeric};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::{
  io::{AsyncReadExt, AsyncWriteExt},
  net::TcpListener,
  time::timeout,
};

const REDIRECT: &str = "http://127.0.0.1:8888/callback";
const SCOPE: &str = "streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state user-top-read user-read-recently-played user-library-read user-library-modify playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-follow-read";
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const DONE_PAGE: &str = "<html><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>Connected to Vi</h2><p>You can close this tab.</p></body></html>";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Token {
  access_token: String,
  expires_in: u64,
}

#[derive(Deserialize)]
struct TokenResp {
  access_token: String,
  refresh_token: Option<String>,
  expires_in: u64,
}

fn challenge(verifier: &str) -> String {
  URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn parse_callback(req: &str) -> Option<(String, String)> {
  let path = req.lines().next()?.split_whitespace().nth(1)?;
  let url = reqwest::Url::parse(&format!("http://127.0.0.1{path}")).ok()?;
  let get = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
  Some((get("code")?, get("state")?))
}

fn refresh_file(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("spotify_refresh"))
}

async fn token_request(form: &[(&str, &str)]) -> Result<TokenResp, String> {
  let r = reqwest::Client::new().post(TOKEN_URL).form(form).send().await.map_err(|e| e.to_string())?;
  if !r.status().is_success() {
    return Err(format!("Spotify token endpoint returned {}", r.status()));
  }
  r.json().await.map_err(|e| e.to_string())
}

fn finish(app: &AppHandle, t: TokenResp) -> Result<Token, String> {
  if let Some(rt) = &t.refresh_token {

    std::fs::write(refresh_file(app)?, rt).map_err(|e| e.to_string())?;
  }
  Ok(Token { access_token: t.access_token, expires_in: t.expires_in })
}

static PENDING: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>> = std::sync::Mutex::new(None);

#[tauri::command]
pub async fn spotify_login(app: AppHandle, client_id: String) -> Result<Token, String> {
  let verifier: String = rand::thread_rng().sample_iter(&Alphanumeric).take(64).map(char::from).collect();
  let state: String = rand::thread_rng().sample_iter(&Alphanumeric).take(16).map(char::from).collect();

  let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel::<()>();
  if let Some(old) = PENDING.lock().map_err(|e| e.to_string())?.replace(cancel_tx) {
    let _ = old.send(());
  }
  let mut listener = None;
  for _ in 0..20 {
    match TcpListener::bind("127.0.0.1:8888").await {
      Ok(l) => { listener = Some(l); break; }
      Err(_) => tokio::time::sleep(Duration::from_millis(150)).await,
    }
  }
  let listener = listener.ok_or("port 8888 is used by another program")?;

  let url = reqwest::Url::parse_with_params(
    "https://accounts.spotify.com/authorize",
    &[
      ("client_id", client_id.as_str()),
      ("response_type", "code"),
      ("redirect_uri", REDIRECT),
      ("scope", SCOPE),
      ("code_challenge_method", "S256"),
      ("code_challenge", &challenge(&verifier)),
      ("state", &state),
    ],
  )
  .map_err(|e| e.to_string())?;
  app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| e.to_string())?;

  let code = timeout(Duration::from_secs(180), async {
    loop {
      let (mut sock, _) = tokio::select! {
        r = listener.accept() => r.map_err(|e| e.to_string())?,
        _ = &mut cancel_rx => return Err("a newer login replaced this one".to_string()),
      };
      let mut buf = vec![0u8; 4096];
      let n = sock.read(&mut buf).await.map_err(|e| e.to_string())?;
      let hit = parse_callback(&String::from_utf8_lossy(&buf[..n]));
      let body = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{DONE_PAGE}", DONE_PAGE.len());
      let _ = sock.write_all(body.as_bytes()).await;

      if let Some((code, st)) = hit {
        return if st == state { Ok(code) } else { Err("state mismatch".to_string()) };
      }
    }
  })
  .await
  .map_err(|_| "login timed out".to_string())??;

  let t = token_request(&[
    ("client_id", &client_id),
    ("grant_type", "authorization_code"),
    ("code", &code),
    ("redirect_uri", REDIRECT),
    ("code_verifier", &verifier),
  ])
  .await?;
  finish(&app, t)
}

#[tauri::command]
pub fn spotify_logout(app: AppHandle) -> Result<(), String> {
  match std::fs::remove_file(refresh_file(&app)?) {
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
    _ => Ok(()),
  }
}

#[tauri::command]
pub async fn spotify_refresh(app: AppHandle, client_id: String) -> Result<Option<Token>, String> {
  let Ok(rt) = std::fs::read_to_string(refresh_file(&app)?) else { return Ok(None) };
  let t = token_request(&[("client_id", &client_id), ("grant_type", "refresh_token"), ("refresh_token", rt.trim())]).await?;
  finish(&app, t).map(Some)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn pkce_matches_rfc7636_vector() {
    assert_eq!(
      challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
  }

  #[test]
  fn parses_callback_and_ignores_others() {
    assert_eq!(
      parse_callback("GET /callback?code=abc%20d&state=xyz HTTP/1.1\r\nHost: x\r\n\r\n"),
      Some(("abc d".into(), "xyz".into()))
    );
    assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1\r\n\r\n"), None);
    assert_eq!(parse_callback("GET /callback?error=access_denied&state=xyz HTTP/1.1\r\n\r\n"), None);
  }
}
