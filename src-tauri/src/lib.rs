use tauri::Manager;

mod fonts;
mod rgb;
mod lastfm;
mod audiocache;
mod ytlogin;
mod cache;
mod discord;
mod eq;
mod plugins;
mod local;
mod proxy;
mod spotify;
mod media;
mod tts;
mod viz;
mod dl;
mod edit;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {

      use tauri::{Emitter, Manager};
      if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
      let _ = app.emit("vi-reopen", ());
    }))
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .manage(local::Audio::spawn())
    .manage(media::Media::new())
    .manage(discord::Discord::default())
    .manage(viz::Loopback::default())
    .invoke_handler(tauri::generate_handler![
      lastfm::lastfm_call,
      lastfm::lastfm_open,
      fonts::list_fonts,
      rgb::rgb_set,
      rgb::rgb_release,
      rgb::rgb_info,
      rgb::rgb_chroma,
      rgb::rgb_chroma_release,
      rgb::rgb_openrgb,
      rgb::rgb_openrgb_release,
      rgb::rgb_wled,
      viz::viz_start,
      viz::viz_stop,
      local::local_scan,
      local::local_play,
      local::local_pause,
      local::local_resume,
      local::local_seek,
      local::local_state,
      local::local_volume,
      spotify::spotify_login,
      spotify::spotify_refresh,
      spotify::spotify_logout,
      media::yt_setup,
      media::yt_search,
      media::yt_stream,
      media::yt_prefetch,
      media::yt_video,
      media::yt_forget,
      media::sc_file,
      media::yt_artist,
      media::dj_line,
      media::download_track,
      edit::wave_peaks,
      edit::export_region,
      media::downloads_dir,
      media::choose_folder,
      media::show_in_folder,
      media::save_image,
      media::translate_lines,
      media::dj_speech,
      media::resolve_link,
      media::search_all,
      media::sc_artist,
      media::yt_artist_images,
      media::yt_open_album,
      media::sc_user_banner,
      media::yt_album,
      media::yt_radio,
      media::billboard_hot100,
      media::sc_shelves,
      media::sc_related,
      media::sc_playlist_tracks,
      media::yt_playlist_tracks,
      media::spotify_embed_import,
      media::apple_page_import,
      ytlogin::yt_signin_open,
      ytlogin::yt_signin_poll,
      ytlogin::yt_signin_cancel,
      ytlogin::yt_signin_status,
      ytlogin::yt_signout,
      media::yt_signin_browser,
      media::yt_browsers,
      cache::cache_size,
      cache::cache_clear,
      discord::discord_set,
      discord::discord_clear,
      eq::eq_set,
      plugins::plugins_list,
      plugins::plugins_open,
      plugins::plugin_fetch,
      plugins::plugin_install,
      plugins::plugin_remove,
      proxy::proxy_url,
      proxy::img_base,
      tts::tts_status,
      tts::tts_install,
      tts::tts_speak,
      tts::tts_remove,
      tts::kokoro_status,
      tts::kokoro_install,
      tts::kokoro_speak,
      tts::kokoro_remove,
    ])
    .setup(|app| {
      ytlogin::set_jar(app.path().app_data_dir()?.join("yt-cookies.txt"));
      let art = app.path().app_cache_dir()?.join("art");
      std::fs::create_dir_all(&art)?;
      app.manage(tauri::async_runtime::block_on(proxy::start(art)));
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
