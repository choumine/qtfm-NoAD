use crate::qtfm::{QtfmClient, BROWSER_USER_AGENT};
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CACHE_CONTROL, CONTENT_LENGTH,
    CONTENT_RANGE, CONTENT_TYPE, ETAG, LAST_MODIFIED, RANGE, REFERER, USER_AGENT,
};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use reqwest::Client;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::RwLock;

const MAX_AUDIO_ENTRIES: usize = 64;
const MAX_COVER_ENTRIES: usize = 256;

#[derive(Debug, Clone)]
struct ProxyEntry {
    url: String,
    referer: String,
    default_content_type: &'static str,
    cache_cover: bool,
}

#[derive(Default)]
struct Bucket {
    by_key: HashMap<String, ProxyEntry>,
    url_to_key: HashMap<String, String>,
    order: VecDeque<String>,
}

impl Bucket {
    fn insert_dedup(
        &mut self,
        key: String,
        entry: ProxyEntry,
        dedup_by_url: bool,
        max_entries: usize,
    ) -> String {
        if dedup_by_url {
            if let Some(existing) = self.url_to_key.get(&entry.url) {
                if self.by_key.contains_key(existing) {
                    return existing.clone();
                }
            }
        }

        let url_clone = entry.url.clone();
        self.by_key.insert(key.clone(), entry);
        if dedup_by_url {
            self.url_to_key.insert(url_clone, key.clone());
        }
        self.order.push_back(key.clone());

        while self.order.len() > max_entries {
            if let Some(evicted_key) = self.order.pop_front() {
                if let Some(removed) = self.by_key.remove(&evicted_key) {
                    if dedup_by_url {
                        if self.url_to_key.get(&removed.url) == Some(&evicted_key) {
                            self.url_to_key.remove(&removed.url);
                        }
                    }
                }
            }
        }

        key
    }
}

#[derive(Clone)]
struct ProxyRegistry {
    port: u16,
    counter: Arc<AtomicU64>,
    audio: Arc<RwLock<Bucket>>,
    covers: Arc<RwLock<Bucket>>,
    client: Client,
    qtfm: Arc<QtfmClient>,
}

impl ProxyRegistry {
    async fn register_audio(&self, url: String, referer: String) -> String {
        let seq = self.counter.fetch_add(1, Ordering::Relaxed);
        let key = format!("a{seq}");
        let mut bucket = self.audio.write().await;
        let final_key = bucket.insert_dedup(
            key,
            ProxyEntry {
                url,
                referer,
                default_content_type: "audio/mp4",
                cache_cover: false,
            },
            false,
            MAX_AUDIO_ENTRIES,
        );
        format!("http://127.0.0.1:{}/stream/{final_key}", self.port)
    }

    async fn register_cover(&self, url: String, referer: String) -> String {
        if url.trim().is_empty() {
            return String::new();
        }
        let seq = self.counter.fetch_add(1, Ordering::Relaxed);
        let key = format!("c{seq}");
        let mut bucket = self.covers.write().await;
        let final_key = bucket.insert_dedup(
            key,
            ProxyEntry {
                url,
                referer,
                default_content_type: "image/jpeg",
                cache_cover: true,
            },
            true,
            MAX_COVER_ENTRIES,
        );
        format!("http://127.0.0.1:{}/cover/{final_key}", self.port)
    }
}

pub struct MediaProxyServer {
    registry: ProxyRegistry,
}

impl MediaProxyServer {
    pub async fn start(qtfm: Arc<QtfmClient>) -> Result<Self, String> {
        let client = Client::builder()
            .http1_only()
            .user_agent(BROWSER_USER_AGENT)
            .connect_timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| format!("初始化本地媒体代理客户端失败: {e}"))?;

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("绑定本地音频代理端口失败: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("获取本地音频代理端口失败: {e}"))?
            .port();

        let registry = ProxyRegistry {
            port,
            counter: Arc::new(AtomicU64::new(1)),
            audio: Arc::new(RwLock::new(Bucket::default())),
            covers: Arc::new(RwLock::new(Bucket::default())),
            client,
            qtfm,
        };

        let app = Router::new()
            .route("/stream/{key}", any(handle_audio_proxy))
            .route("/cover/{key}", any(handle_cover_proxy))
            .route(
                "/resolve/{channel_id}/{program_id}",
                get(handle_resolve_audio),
            )
            .with_state(registry.clone());

        tokio::spawn(async move {
            if let Err(err) = axum::serve(listener, app).await {
                eprintln!("Local media proxy server stopped: {err}");
            }
        });

        Ok(Self { registry })
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.registry.port)
    }

    pub async fn register_audio(&self, url: String, referer: String) -> String {
        self.registry.register_audio(url, referer).await
    }

    pub async fn register_cover(&self, url: String, referer: String) -> String {
        self.registry.register_cover(url, referer).await
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalResolveResponse {
    stream_url: String,
    direct_url: String,
    channel_id: String,
    program_id: String,
}

#[derive(Serialize)]
struct LocalErrorResponse {
    error: String,
}

async fn handle_resolve_audio(
    State(registry): State<ProxyRegistry>,
    Path((channel_id, program_id)): Path<(String, String)>,
) -> Response {
    if channel_id.is_empty()
        || program_id.is_empty()
        || !channel_id.chars().all(|c| c.is_ascii_digit())
        || !program_id.chars().all(|c| c.is_ascii_digit())
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(LocalErrorResponse {
                error: "无效的频道或节目 ID".to_string(),
            }),
        )
            .into_response();
    }

    match registry
        .qtfm
        .resolve_upstream_audio_url(&channel_id, &program_id)
        .await
    {
        Ok((direct_url, referer)) => {
            let stream_url = registry.register_audio(direct_url.clone(), referer).await;
            let mut resp = Json(LocalResolveResponse {
                stream_url,
                direct_url,
                channel_id,
                program_id,
            })
            .into_response();
            apply_cors_headers(resp.headers_mut());
            resp
        }
        Err(err) => {
            let mut resp = (
                StatusCode::BAD_GATEWAY,
                Json(LocalErrorResponse { error: err }),
            )
                .into_response();
            apply_cors_headers(resp.headers_mut());
            resp
        }
    }
}

fn apply_cors_headers(headers: &mut HeaderMap) {
    headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(
        ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, OPTIONS"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Range, Content-Type"),
    );
    headers.insert(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Length, Content-Range, Accept-Ranges, Content-Type"),
    );
}

async fn handle_audio_proxy(
    State(registry): State<ProxyRegistry>,
    Path(key): Path<String>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    let entry = {
        let bucket = registry.audio.read().await;
        bucket.by_key.get(&key).cloned()
    };
    forward_entry(&registry.client, entry, method, req_headers).await
}

async fn handle_cover_proxy(
    State(registry): State<ProxyRegistry>,
    Path(key): Path<String>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    let entry = {
        let bucket = registry.covers.read().await;
        bucket.by_key.get(&key).cloned()
    };
    forward_entry(&registry.client, entry, method, req_headers).await
}

async fn forward_entry(
    client: &Client,
    entry: Option<ProxyEntry>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut());
        return resp;
    }

    if method != Method::GET && method != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }

    let Some(entry) = entry else {
        return (StatusCode::NOT_FOUND, "Media stream key not found").into_response();
    };

    let mut upstream_req = if method == Method::HEAD {
        client.head(&entry.url)
    } else {
        client.get(&entry.url)
    };

    upstream_req = upstream_req
        .header(USER_AGENT, BROWSER_USER_AGENT)
        .header(REFERER, &entry.referer);

    if let Some(range) = req_headers.get(RANGE) {
        upstream_req = upstream_req.header(RANGE, range.clone());
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(err) => {
            let mut resp = (
                StatusCode::BAD_GATEWAY,
                format!("Upstream stream error: {err}"),
            )
                .into_response();
            apply_cors_headers(resp.headers_mut());
            return resp;
        }
    };

    let status = StatusCode::from_u16(upstream_resp.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);

    let mut out_headers = HeaderMap::new();
    apply_cors_headers(&mut out_headers);

    for name in [
        CONTENT_TYPE,
        CONTENT_LENGTH,
        CONTENT_RANGE,
        ACCEPT_RANGES,
        ETAG,
        LAST_MODIFIED,
        CACHE_CONTROL,
    ] {
        if let Some(val) = upstream_resp.headers().get(&name) {
            out_headers.insert(name, val.clone());
        }
    }

    // Qingting's CDN often serves .m4a (MP4/AAC) streams with `Content-Type: audio/mpeg`.
    // Normalizing .m4a streams to `audio/mp4` prevents WebView2/Android media pipeline misdetection.
    let path_without_query = entry.url.split('?').next().unwrap_or(&entry.url);
    if !entry.cache_cover && path_without_query.to_ascii_lowercase().ends_with(".m4a") {
        out_headers.insert(CONTENT_TYPE, HeaderValue::from_static("audio/mp4"));
    } else if !out_headers.contains_key(CONTENT_TYPE) {
        out_headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static(entry.default_content_type),
        );
    }

    if !out_headers.contains_key(ACCEPT_RANGES) {
        out_headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }

    if entry.cache_cover && !out_headers.contains_key(CACHE_CONTROL) {
        out_headers.insert(
            CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=3600"),
        );
    }

    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(upstream_resp.bytes_stream())
    };

    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = out_headers;
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header::RANGE;
    use axum::routing::get;

    #[tokio::test]
    async fn proxies_audio_with_range_and_cors_headers() {
        let sample_bytes: &'static [u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let upstream_app = Router::new().route(
            "/test.m4a",
            get(move |headers: HeaderMap| async move {
                let has_referer = headers
                    .get(REFERER)
                    .and_then(|v| v.to_str().ok())
                    .map(|v| v.contains("qtfm.cn"))
                    .unwrap_or(false);
                assert!(has_referer, "Referer header must be forwarded");

                if let Some(range_val) = headers.get(RANGE).and_then(|v| v.to_str().ok()) {
                    if range_val == "bytes=0-9" {
                        let mut resp = Response::new(Body::from(&sample_bytes[0..10]));
                        *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
                        resp.headers_mut()
                            .insert(CONTENT_TYPE, HeaderValue::from_static("audio/mp4"));
                        resp.headers_mut().insert(
                            CONTENT_RANGE,
                            HeaderValue::from_static("bytes 0-9/36"),
                        );
                        return resp;
                    }
                }

                let mut resp = Response::new(Body::from(sample_bytes));
                resp.headers_mut()
                    .insert(CONTENT_TYPE, HeaderValue::from_static("audio/mp4"));
                resp
            }),
        );

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_app).await;
        });

        let qtfm = Arc::new(QtfmClient::new().unwrap());
        let proxy = MediaProxyServer::start(qtfm).await.unwrap();
        let proxied_url = proxy
            .register_audio(
                format!("http://127.0.0.1:{upstream_port}/test.m4a"),
                "https://www.qtfm.cn/channels/418553/".to_string(),
            )
            .await;

        let client = Client::new();
        let res = client
            .get(&proxied_url)
            .header(RANGE, "bytes=0-9")
            .send()
            .await
            .unwrap();

        assert_eq!(res.status().as_u16(), 206);
        assert_eq!(
            res.headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            res.headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes 0-9/36")
        );
        let body = res.bytes().await.unwrap();
        assert_eq!(&body[..], b"0123456789");
    }

    #[tokio::test]
    async fn deduplicates_repeated_cover_urls() {
        let qtfm = Arc::new(QtfmClient::new().unwrap());
        let proxy = MediaProxyServer::start(qtfm).await.unwrap();
        let u1 = proxy
            .register_cover(
                "https://pic.qtfm.cn/c.jpg".to_string(),
                "https://www.qtfm.cn/".to_string(),
            )
            .await;
        let u2 = proxy
            .register_cover(
                "https://pic.qtfm.cn/c.jpg".to_string(),
                "https://www.qtfm.cn/".to_string(),
            )
            .await;
        assert_eq!(u1, u2);
    }

    #[tokio::test]
    async fn rejects_non_numeric_resolve_ids() {
        let qtfm = Arc::new(QtfmClient::new().unwrap());
        let proxy = MediaProxyServer::start(qtfm).await.unwrap();
        let client = Client::new();
        let res = client
            .get(format!("{}/resolve/abc/123", proxy.base_url()))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 400);
    }
}
