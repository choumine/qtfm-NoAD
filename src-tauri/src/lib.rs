mod proxy;
mod qtfm;

use proxy::MediaProxyServer;
use qtfm::{PlaylistResponse, ProgramItem, QtfmClient, ResolvedAudio, DEFAULT_CHANNEL_URL};
use serde::Serialize;
use std::sync::Arc;
use tauri::{Manager, State};

struct AppState {
    qtfm: Arc<QtfmClient>,
    proxy: Arc<MediaProxyServer>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgramsPageResponse {
    programs: Vec<ProgramItem>,
    page: u32,
    page_size: u32,
    total: u64,
    has_more: bool,
}

#[tauri::command]
fn get_default_channel_url() -> String {
    DEFAULT_CHANNEL_URL.to_string()
}

#[tauri::command]
fn get_local_proxy_base_url(state: State<'_, AppState>) -> String {
    state.proxy.base_url()
}

#[tauri::command]
async fn fetch_channel_playlist(
    state: State<'_, AppState>,
    url: String,
    page: Option<u32>,
    page_size: Option<u32>,
    order: Option<String>,
) -> Result<PlaylistResponse, String> {
    let page = page.unwrap_or(1);
    let page_size = page_size.unwrap_or(30);
    let order = order.unwrap_or_else(|| "asc".to_string());

    let mut playlist = state
        .qtfm
        .fetch_playlist(&url, page, page_size, &order)
        .await?;

    // Proxy cover images through the local loopback server so Referer-protected CDNs always render.
    let referer = playlist.channel.source_url.clone();
    if !playlist.channel.cover.is_empty() {
        playlist.channel.cover = state
            .proxy
            .register_cover(playlist.channel.cover.clone(), referer.clone())
            .await;
    }

    for item in &mut playlist.programs {
        if !item.cover.is_empty() && !item.cover.starts_with("http://127.0.0.1:") {
            item.cover = state
                .proxy
                .register_cover(item.cover.clone(), referer.clone())
                .await;
        }
    }

    Ok(playlist)
}

#[tauri::command]
async fn fetch_more_programs(
    state: State<'_, AppState>,
    channel_id: String,
    version: String,
    cover: String,
    page: u32,
    page_size: Option<u32>,
    order: Option<String>,
) -> Result<ProgramsPageResponse, String> {
    let page_size = page_size.unwrap_or(30);
    let order = order.unwrap_or_else(|| "asc".to_string());

    let (mut programs, total, has_more) = state
        .qtfm
        .fetch_programs_only(&channel_id, &version, &cover, page, page_size, &order)
        .await?;

    let referer = format!("https://www.qtfm.cn/channels/{channel_id}/");
    for item in &mut programs {
        if !item.cover.is_empty() && !item.cover.starts_with("http://127.0.0.1:") {
            item.cover = state
                .proxy
                .register_cover(item.cover.clone(), referer.clone())
                .await;
        }
    }

    Ok(ProgramsPageResponse {
        programs,
        page,
        page_size,
        total,
        has_more,
    })
}

#[tauri::command]
async fn resolve_program_audio(
    state: State<'_, AppState>,
    channel_id: String,
    program_id: String,
) -> Result<ResolvedAudio, String> {
    let (direct_url, referer) = state
        .qtfm
        .resolve_upstream_audio_url(&channel_id, &program_id)
        .await?;

    let stream_url = state
        .proxy
        .register_audio(direct_url.clone(), referer)
        .await;

    Ok(ResolvedAudio {
        stream_url,
        direct_url,
        channel_id,
        program_id,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let qtfm = Arc::new(QtfmClient::new().map_err(|e| std::io::Error::other(e))?);
            let proxy = tauri::async_runtime::block_on(MediaProxyServer::start(Arc::clone(&qtfm)))
                .map_err(|e| std::io::Error::other(e))?;

            app.manage(AppState {
                qtfm,
                proxy: Arc::new(proxy),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_default_channel_url,
            get_local_proxy_base_url,
            fetch_channel_playlist,
            fetch_more_programs,
            resolve_program_audio,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
