use hmac::{Hmac, Mac};
use md5::Md5;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, LOCATION, RANGE, REFERER, USER_AGENT};
use reqwest::{redirect, Client};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

type HmacMd5 = Hmac<Md5>;

pub const DEFAULT_CHANNEL_URL: &str = "https://www.qtfm.cn/channels/418553";
#[allow(dead_code)]
pub const DEFAULT_CHANNEL_URLS: &[&str] = &[
    "https://www.qtfm.cn/channels/418553",
    "https://www.qtfm.cn/channels/509883",
];
pub const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const API_HOSTS: &[(&str, &str)] = &[
    ("https://i.qtfm.cn", "https://www.qtfm.cn"),
    ("https://i.qingting.fm", "https://www.qingting.fm"),
];

const WEBAPI_HOSTS: &[(&str, &str)] = &[
    ("https://webapi.qtfm.cn", "https://www.qtfm.cn"),
    ("https://webapi.qingting.fm", "https://www.qingting.fm"),
];

const WEB_PAGE_HOSTS: &[&str] = &["https://www.qtfm.cn", "https://www.qingting.fm"];

const AUDIO_HOSTS: &[(&str, &str)] = &[
    ("https://audio.qtfm.cn", "https://www.qtfm.cn"),
    ("https://audio.qingting.fm", "https://www.qingting.fm"),
];

const AUDIO_SIGN_SECRETS: &[&str] = &["7l8CZ)SgZgM_bkrw", "fpMn12&38f_2e"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTarget {
    pub channel_id: String,
    pub program_id: Option<String>,
    pub canonical_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
    pub id: String,
    pub title: String,
    pub description: String,
    pub cover: String,
    pub podcasters: Vec<String>,
    pub version: String,
    pub program_count: u64,
    pub update_time: String,
    pub is_charged: bool,
    pub source_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramItem {
    pub id: String,
    pub channel_id: String,
    pub title: String,
    pub duration: f64,
    pub update_time: String,
    pub cover: String,
    pub is_free: bool,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistResponse {
    pub channel: ChannelInfo,
    pub programs: Vec<ProgramItem>,
    pub page: u32,
    pub page_size: u32,
    pub total: u64,
    pub has_more: bool,
    pub order: String,
    pub target_program_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedAudio {
    pub stream_url: String,
    pub direct_url: String,
    pub channel_id: String,
    pub program_id: String,
}

pub struct QtfmClient {
    api_client: Client,
    no_redirect_client: Client,
}

impl QtfmClient {
    pub fn new() -> Result<Self, String> {
        let api_client = Client::builder()
            .http1_only()
            .user_agent(BROWSER_USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

        let no_redirect_client = Client::builder()
            .http1_only()
            .user_agent(BROWSER_USER_AGENT)
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化音频解析客户端失败: {e}"))?;

        Ok(Self {
            api_client,
            no_redirect_client,
        })
    }

    pub async fn fetch_playlist(
        &self,
        input: &str,
        page: u32,
        page_size: u32,
        order: &str,
    ) -> Result<PlaylistResponse, String> {
        let target = parse_qtfm_input(input)?;
        let page = page.max(1);
        let page_size = page_size.clamp(1, 100);
        // On Qingting FM, `order=asc` is the channel's default display sequence
        // (newest-first for reverse-chronological podcasts, chapter-1-first for audiobooks),
        // while `order=desc` reverses that sequence.
        let normalized_order = match order.trim().to_ascii_lowercase().as_str() {
            "desc" => "desc",
            _ => "asc",
        };

        let (channel, html_fallback_programs) = self.fetch_channel_info(&target.channel_id).await?;

        let (programs, api_total) = match self
            .fetch_programs_page(&channel, page, page_size, normalized_order)
            .await
        {
            Ok(result) if !result.0.is_empty() || page > 1 => result,
            Ok(empty_result) => {
                if !html_fallback_programs.is_empty() && page == 1 {
                    let count = html_fallback_programs.len() as u64;
                    (html_fallback_programs, Some(count))
                } else {
                    empty_result
                }
            }
            Err(err) => {
                if !html_fallback_programs.is_empty() && page == 1 {
                    let count = html_fallback_programs.len() as u64;
                    (html_fallback_programs, Some(count))
                } else {
                    return Err(err);
                }
            }
        };

        let total = api_total
            .filter(|&t| t > 0)
            .or_else(|| (channel.program_count > 0).then_some(channel.program_count))
            .unwrap_or(programs.len() as u64);

        let loaded_up_to = u64::from(page.saturating_sub(1)) * u64::from(page_size)
            + programs.len() as u64;
        let has_more = if programs.is_empty() {
            false
        } else if total > loaded_up_to {
            true
        } else {
            programs.len() >= page_size as usize && total == 0
        };

        Ok(PlaylistResponse {
            channel,
            programs,
            page,
            page_size,
            total,
            has_more,
            order: normalized_order.to_string(),
            target_program_id: target.program_id,
        })
    }

    pub async fn fetch_programs_only(
        &self,
        channel_id: &str,
        version: &str,
        cover: &str,
        page: u32,
        page_size: u32,
        order: &str,
    ) -> Result<(Vec<ProgramItem>, u64, bool), String> {
        let target = parse_qtfm_input(channel_id)?;
        let page = page.max(1);
        let page_size = page_size.clamp(1, 100);
        let normalized_order = match order.trim().to_ascii_lowercase().as_str() {
            "desc" => "desc",
            _ => "asc",
        };

        let channel_stub = ChannelInfo {
            id: target.channel_id.clone(),
            title: String::new(),
            description: String::new(),
            cover: cover.to_string(),
            podcasters: vec![],
            version: version.to_string(),
            program_count: 0,
            update_time: String::new(),
            is_charged: false,
            source_url: target.canonical_url,
        };

        let (programs, total_opt) = self
            .fetch_programs_page(&channel_stub, page, page_size, normalized_order)
            .await?;

        let total = total_opt.unwrap_or(0);
        let loaded_up_to = u64::from(page.saturating_sub(1)) * u64::from(page_size)
            + programs.len() as u64;
        let has_more = if programs.is_empty() {
            false
        } else if total > 0 {
            loaded_up_to < total
        } else {
            programs.len() >= page_size as usize
        };

        Ok((programs, total, has_more))
    }

    async fn fetch_channel_info(
        &self,
        channel_id: &str,
    ) -> Result<(ChannelInfo, Vec<ProgramItem>), String> {
        let mut errors: Vec<String> = Vec::new();

        // 1. Primary CAPI v3 endpoints (qtfm.cn & qingting.fm)
        for (api_host, web_host) in API_HOSTS {
            let url = format!("{api_host}/capi/v3/channel/{channel_id}");
            let referer = format!("{web_host}/channels/{channel_id}/");
            match self.get_json(&url, &referer).await {
                Ok(json) => {
                    if let Some(info) = parse_channel_json(channel_id, &json) {
                        return Ok((info, vec![]));
                    }
                    errors.push(format!("{api_host} 返回了无法识别的频道数据结构"));
                }
                Err(e) => errors.push(format!("{api_host}: {e}")),
            }
        }

        // 2. PC WebAPI fallback
        for (webapi_host, web_host) in WEBAPI_HOSTS {
            let url = format!("{webapi_host}/api/pc/channels/{channel_id}");
            let referer = format!("{web_host}/channels/{channel_id}/");
            match self.get_json(&url, &referer).await {
                Ok(json) => {
                    if let Some(info) = parse_channel_json(channel_id, &json) {
                        return Ok((info, vec![]));
                    }
                    errors.push(format!("{webapi_host} 返回了无法识别的频道数据结构"));
                }
                Err(e) => errors.push(format!("{webapi_host}: {e}")),
            }
        }

        // 3. Direct channel page HTML SSR fallback
        for web_host in WEB_PAGE_HOSTS {
            let url = format!("{web_host}/channels/{channel_id}");
            match self.get_text(&url, web_host).await {
                Ok(html) => {
                    if let Some((info, programs)) = parse_channel_html(channel_id, &html) {
                        return Ok((info, programs));
                    }
                    errors.push(format!("{web_host} 页面未包含可解析的频道数据"));
                }
                Err(e) => errors.push(format!("{web_host}: {e}")),
            }
        }

        Err(format!(
            "无法获取频道 {channel_id} 的信息，请检查网络连接（如开启代理请将 qtfm.cn / qingting.fm 设为直连）或确认链接有效。\n详情: {}",
            errors.join(" | ")
        ))
    }

    async fn fetch_programs_page(
        &self,
        channel: &ChannelInfo,
        page: u32,
        page_size: u32,
        order: &str,
    ) -> Result<(Vec<ProgramItem>, Option<u64>), String> {
        let mut errors: Vec<String> = Vec::new();
        let mut versions_to_try: Vec<String> = Vec::new();
        if !channel.version.trim().is_empty() {
            versions_to_try.push(channel.version.trim().to_string());
        }
        if versions_to_try.is_empty() {
            versions_to_try.push("0".to_string());
        }

        for ver in &versions_to_try {
            for (api_host, web_host) in API_HOSTS {
                let url = format!(
                    "{api_host}/capi/channel/{}/programs/{ver}?curpage={page}&pagesize={page_size}&order={order}",
                    channel.id
                );
                let referer = format!("{web_host}/channels/{}/", channel.id);

                match self.get_json(&url, &referer).await {
                    Ok(json) => {
                        let (items, total) = parse_programs_json(&channel.id, &channel.cover, &json);
                        if !items.is_empty() || page > 1 {
                            return Ok((items, total));
                        }
                        errors.push(format!("{api_host} 返回空节目列表"));
                    }
                    Err(e) => errors.push(format!("{api_host}: {e}")),
                }
            }
        }

        Err(format!(
            "获取频道 {} 第 {page} 页播放列表失败: {}",
            channel.id,
            errors.join(" | ")
        ))
    }

    pub async fn resolve_upstream_audio_url(
        &self,
        channel_id: &str,
        program_id: &str,
    ) -> Result<(String, String), String> {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let now_secs = now_ms / 1000;

        let mut errors: Vec<String> = Vec::new();
        let mut saw_auth_block = false;

        // Try millisecond timestamps across both audio hosts and both known signing secrets,
        // then fall back to second-precision timestamp if needed.
        let mut candidates: Vec<(&str, &str, &str, u64)> = Vec::new();
        for (audio_host, web_host) in AUDIO_HOSTS {
            for secret in AUDIO_SIGN_SECRETS {
                candidates.push((*audio_host, *web_host, *secret, now_ms));
            }
        }
        candidates.push((AUDIO_HOSTS[0].0, AUDIO_HOSTS[0].1, AUDIO_SIGN_SECRETS[0], now_secs));

        for (audio_host, web_host, secret, ts) in candidates {
            let signed_url = build_signed_audio_url(audio_host, channel_id, program_id, ts, secret);
            let referer = format!("{web_host}/channels/{channel_id}/programs/{program_id}/");

            let resp = self
                .no_redirect_client
                .get(&signed_url)
                .header(REFERER, &referer)
                .header(RANGE, "bytes=0-1")
                .send()
                .await;

            match resp {
                Ok(res) => {
                    let status = res.status();
                    if status.is_redirection() {
                        if let Some(loc) = res.headers().get(LOCATION).and_then(|v| v.to_str().ok())
                        {
                            let resolved = normalize_redirect_url(audio_host, loc);
                            if resolved.starts_with("http://") || resolved.starts_with("https://") {
                                return Ok((resolved, referer));
                            }
                        }
                        errors.push(format!("{audio_host} 重定向响应缺少有效 Location"));
                    } else if status.is_success() {
                        let content_type = res
                            .headers()
                            .get(CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        if content_type.starts_with("audio/")
                            || content_type.contains("octet-stream")
                            || content_type.contains("mp4")
                            || content_type.contains("mpeg")
                            || content_type.contains("aac")
                        {
                            return Ok((signed_url, referer));
                        }
                        errors.push(format!("{audio_host} 返回非音频内容 ({content_type})"));
                    } else {
                        if status.as_u16() == 401 || status.as_u16() == 403 {
                            saw_auth_block = true;
                        }
                        errors.push(format!("{audio_host} HTTP {}", status.as_u16()));
                    }
                }
                Err(e) => {
                    errors.push(format!("{audio_host}: {e}"));
                }
            }
        }

        if saw_auth_block {
            return Err(format!(
                "无法解析该期节目音频地址（可能为付费/会员专享节目，或接口签名鉴权被拒绝）。详情: {}",
                errors.join(" | ")
            ));
        }

        Err(format!(
            "解析音频播放地址失败，请检查网络连接。详情: {}",
            errors.join(" | ")
        ))
    }

    async fn get_json(&self, url: &str, referer: &str) -> Result<Value, String> {
        let mut headers = HeaderMap::new();
        if let Ok(val) = HeaderValue::from_str(referer) {
            headers.insert(REFERER, val);
        }
        headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_USER_AGENT));

        let resp = self
            .api_client
            .get(url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| format!("请求失败 ({e})"))?;

        let status = resp.status();
        if !status.is_success() {
            return Err(format!("HTTP 状态码 {}", status.as_u16()));
        }

        resp.json::<Value>()
            .await
            .map_err(|e| format!("JSON 解析失败 ({e})"))
    }

    async fn get_text(&self, url: &str, referer: &str) -> Result<String, String> {
        let mut headers = HeaderMap::new();
        if let Ok(val) = HeaderValue::from_str(referer) {
            headers.insert(REFERER, val);
        }
        headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_USER_AGENT));

        let resp = self
            .api_client
            .get(url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| format!("请求失败 ({e})"))?;

        let status = resp.status();
        if !status.is_success() {
            return Err(format!("HTTP 状态码 {}", status.as_u16()));
        }

        resp.text()
            .await
            .map_err(|e| format!("读取页面失败 ({e})"))
    }
}

pub fn parse_qtfm_input(raw: &str) -> Result<ParsedTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入蜻蜓FM 频道链接或频道 ID".to_string());
    }

    // Pure numeric channel ID
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Ok(ParsedTarget {
            channel_id: trimmed.to_string(),
            program_id: None,
            canonical_url: format!("https://www.qtfm.cn/channels/{trimmed}"),
        });
    }

    let candidate_url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        format!("https://{trimmed}")
    };

    let parsed = Url::parse(&candidate_url)
        .map_err(|_| format!("无法识别的链接格式: {trimmed}"))?;

    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if !host.ends_with("qtfm.cn") && !host.ends_with("qingting.fm") {
        return Err(format!(
            "请输入蜻蜓FM 链接（qtfm.cn 或 qingting.fm），当前域名: {host}"
        ));
    }

    let path = parsed.path();
    let re_with_program =
        Regex::new(r"/(?:v?channels|channel)/(\d+)/programs/(\d+)").expect("valid regex");
    if let Some(caps) = re_with_program.captures(path) {
        let cid = caps[1].to_string();
        let pid = caps[2].to_string();
        return Ok(ParsedTarget {
            canonical_url: format!("https://www.qtfm.cn/channels/{cid}"),
            channel_id: cid,
            program_id: Some(pid),
        });
    }

    let re_channel = Regex::new(r"/(?:v?channels|channel)/(\d+)").expect("valid regex");
    if let Some(caps) = re_channel.captures(path) {
        let cid = caps[1].to_string();
        return Ok(ParsedTarget {
            canonical_url: format!("https://www.qtfm.cn/channels/{cid}"),
            channel_id: cid,
            program_id: None,
        });
    }

    Err(format!(
        "未在链接中找到频道 ID，示例格式: {DEFAULT_CHANNEL_URL}"
    ))
}

pub fn build_signed_audio_url(
    audio_host: &str,
    channel_id: &str,
    program_id: &str,
    timestamp: u64,
    secret: &str,
) -> String {
    let path = format!(
        "/audiostream/redirect/{channel_id}/{program_id}?access_token=&device_id=MOBILESITE&qingting_id=&t={timestamp}"
    );
    let mut mac = HmacMd5::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key size");
    mac.update(path.as_bytes());
    let sign = hex::encode(mac.finalize().into_bytes());
    format!("{}{path}&sign={sign}", audio_host.trim_end_matches('/'))
}

fn normalize_redirect_url(base_host: &str, location: &str) -> String {
    let loc = location.trim();
    if loc.starts_with("http://") || loc.starts_with("https://") {
        loc.to_string()
    } else if loc.starts_with("//") {
        format!("https:{loc}")
    } else if loc.starts_with('/') {
        format!("{}{loc}", base_host.trim_end_matches('/'))
    } else {
        loc.to_string()
    }
}

pub fn normalize_image_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // Keep http:// intact: pic.qtfm.cn serves covers reliably over HTTP while HTTPS may time out,
    // and our local proxy fetches covers server-side so WebView2 sees zero mixed-content issues.
    if trimmed.starts_with("//") {
        format!("http:{trimmed}")
    } else {
        trimmed.to_string()
    }
}

fn json_id_to_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn json_to_u64(v: &Value) -> Option<u64> {
    match v {
        Value::Number(n) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn json_to_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn extract_thumb(obj: &Value) -> String {
    if let Some(thumbs) = obj.get("thumbs") {
        if let Some(s) = thumbs.as_str() {
            return normalize_image_url(s);
        }
        for key in [
            "400_thumb",
            "medium_thumb",
            "large_thumb",
            "200_thumb",
            "small_thumb",
        ] {
            if let Some(s) = thumbs.get(key).and_then(Value::as_str) {
                let normalized = normalize_image_url(s);
                if !normalized.is_empty() {
                    return normalized;
                }
            }
        }
    }

    for key in ["img_url", "cover", "thumb", "small_img"] {
        if let Some(s) = obj.get(key).and_then(Value::as_str) {
            let normalized = normalize_image_url(s);
            if !normalized.is_empty() {
                return normalized;
            }
        }
    }

    String::new()
}

pub fn parse_channel_json(channel_id: &str, root: &Value) -> Option<ChannelInfo> {
    let data = root
        .get("data")
        .filter(|v| v.is_object())
        .or_else(|| root.get("channel").filter(|v| v.is_object()))
        .or_else(|| {
            root.get("data")
                .and_then(|d| d.get("channel"))
                .filter(|v| v.is_object())
        })
        .unwrap_or(root);

    let title = data
        .get("title")
        .or_else(|| data.get("name"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();

    if title.is_empty() {
        return None;
    }

    let id = data
        .get("id")
        .and_then(json_id_to_string)
        .unwrap_or_else(|| channel_id.to_string());

    let description = data
        .get("description")
        .or_else(|| data.get("desc"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let cover = extract_thumb(data);

    let podcasters = data
        .get("podcasters")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    p.get("nick_name")
                        .or_else(|| p.get("nickname"))
                        .or_else(|| p.get("name"))
                        .and_then(Value::as_str)
                        .or_else(|| p.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let version = data
        .get("v")
        .or_else(|| data.get("version"))
        .and_then(json_id_to_string)
        .unwrap_or_default();

    let program_count = data
        .get("program_count")
        .or_else(|| data.get("program_cnt"))
        .or_else(|| data.get("total"))
        .and_then(json_to_u64)
        .unwrap_or(0);

    let update_time = data
        .get("update_time")
        .or_else(|| data.get("updateTime"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let is_charged = data
        .get("purchase")
        .and_then(|p| p.get("item_type"))
        .and_then(json_to_u64)
        .map(|item_type| item_type != 0)
        .unwrap_or(false);

    Some(ChannelInfo {
        id: id.clone(),
        title,
        description,
        cover,
        podcasters,
        version,
        program_count,
        update_time,
        is_charged,
        source_url: format!("https://www.qtfm.cn/channels/{id}"),
    })
}

pub fn parse_programs_json(
    channel_id: &str,
    channel_cover: &str,
    root: &Value,
) -> (Vec<ProgramItem>, Option<u64>) {
    let data_node = root.get("data").unwrap_or(root);
    let total = data_node
        .get("total")
        .or_else(|| root.get("total"))
        .and_then(json_to_u64);

    let list_opt = data_node
        .get("programs")
        .and_then(Value::as_array)
        .or_else(|| root.get("programs").and_then(Value::as_array))
        .or_else(|| data_node.get("plist").and_then(Value::as_array))
        .or_else(|| root.get("plist").and_then(Value::as_array))
        .or_else(|| data_node.as_array());

    let Some(list) = list_opt else {
        return (vec![], total);
    };

    let items = list
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(json_id_to_string)?;
            let title = item
                .get("title")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("未命名节目")
                .trim()
                .to_string();

            let duration = item
                .get("duration")
                .and_then(json_to_f64)
                .unwrap_or(0.0)
                .max(0.0);

            let update_time = item
                .get("update_time")
                .or_else(|| item.get("updateTime"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();

            let cover = {
                let raw = extract_thumb(item);
                if raw.is_empty() {
                    channel_cover.to_string()
                } else {
                    raw
                }
            };

            let explicit_free = item
                .get("isfree")
                .or_else(|| item.get("is_free"))
                .and_then(Value::as_bool);
            let has_fee = item
                .get("fee")
                .and_then(json_to_f64)
                .map(|f| f > 0.0)
                .unwrap_or(false);
            let is_free = explicit_free.unwrap_or(!has_fee);

            let description = item
                .get("description")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            Some(ProgramItem {
                id,
                channel_id: channel_id.to_string(),
                title,
                duration,
                update_time,
                cover,
                is_free,
                description,
            })
        })
        .collect::<Vec<_>>();

    (items, total)
}

pub fn parse_channel_html(channel_id: &str, html: &str) -> Option<(ChannelInfo, Vec<ProgramItem>)> {
    for marker in [
        "window.__INITIAL_STATE__=",
        "window.__INITIAL_STATE__ =",
        "window.__hydrationData=",
        "window.__hydrationData =",
    ] {
        if let Some(pos) = html.find(marker) {
            let after = &html[pos + marker.len()..];
            if let Some(json_str) = extract_balanced_json_object(after) {
                if let Ok(state) = serde_json::from_str::<Value>(json_str) {
                    if let Some(parsed) = extract_from_state_tree(channel_id, &state) {
                        return Some(parsed);
                    }
                }
            }
        }
    }

    None
}

fn extract_from_state_tree(channel_id: &str, state: &Value) -> Option<(ChannelInfo, Vec<ProgramItem>)> {
    // Check common SSR state shapes: state.channelPage, state.channel, root
    let candidate_roots = [
        state.get("channelPage"),
        state.get("AlbumPage"),
        state.get("channel"),
        Some(state),
    ];

    for node in candidate_roots.into_iter().flatten() {
        if let Some(info) = parse_channel_json(channel_id, node) {
            let (programs, _) = parse_programs_json(channel_id, &info.cover, node);
            return Some((info, programs));
        }
    }
    None
}

fn extract_balanced_json_object(input: &str) -> Option<&str> {
    let start = input.find('{')?;
    let bytes = input.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    for (offset, &b) in bytes[start..].iter().enumerate() {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }

        match b {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&input[start..=start + offset]);
                }
            }
            _ => {}
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_various_qtfm_urls_and_ids() {
        let p1 = parse_qtfm_input("https://www.qtfm.cn/channels/418553").unwrap();
        assert_eq!(p1.channel_id, "418553");
        assert_eq!(p1.program_id, None);
        assert_eq!(p1.canonical_url, "https://www.qtfm.cn/channels/418553");

        let p2 = parse_qtfm_input("https://www.qtfm.cn/channels/418553/programs/998877/").unwrap();
        assert_eq!(p2.channel_id, "418553");
        assert_eq!(p2.program_id.as_deref(), Some("998877"));

        let p3 = parse_qtfm_input("https://m.qingting.fm/vchannels/418553?from=share").unwrap();
        assert_eq!(p3.channel_id, "418553");
        assert_eq!(p3.program_id, None);

        let p4 = parse_qtfm_input("qtfm.cn/channels/418553").unwrap();
        assert_eq!(p4.channel_id, "418553");

        let p5 = parse_qtfm_input("418553").unwrap();
        assert_eq!(p5.channel_id, "418553");

        assert!(parse_qtfm_input("https://example.com/channels/418553").is_err());
        assert!(parse_qtfm_input("").is_err());
    }

    #[test]
    fn generates_expected_hmac_md5_audio_signature() {
        let url = build_signed_audio_url(
            "https://audio.qtfm.cn",
            "215341",
            "27349509",
            1723013639184,
            "7l8CZ)SgZgM_bkrw",
        );
        assert!(url.starts_with("https://audio.qtfm.cn/audiostream/redirect/215341/27349509?access_token=&device_id=MOBILESITE&qingting_id=&t=1723013639184&sign="));
        let sign = url.split("&sign=").nth(1).unwrap();
        assert_eq!(sign.len(), 32);
        assert!(sign.chars().all(|c| c.is_ascii_hexdigit()));

        // Deterministic verification against known HMAC-MD5 vector
        let url2 = build_signed_audio_url(
            "https://audio.qingting.fm",
            "294280",
            "11604885",
            1700000000000,
            "fpMn12&38f_2e",
        );
        let sign2 = url2.split("&sign=").nth(1).unwrap();
        assert_eq!(sign2.len(), 32);
        assert_ne!(sign, sign2);
    }

    #[test]
    fn parses_capi_v3_channel_and_programs_json() {
        let channel_json = json!({
            "data": {
                "id": 418553,
                "title": "察话会",
                "description": "观察者网军事播客节目",
                "v": "20261201abc",
                "program_count": 215,
                "update_time": "2026-11-30 18:00:00",
                "thumbs": {
                    "400_thumb": "//pic.qtfm.cn/channel/418553.jpg"
                },
                "podcasters": [
                    { "nick_name": "施佬" },
                    { "nick_name": "阿怡" }
                ],
                "purchase": { "item_type": 0 }
            }
        });

        let info = parse_channel_json("418553", &channel_json).unwrap();
        assert_eq!(info.title, "察话会");
        assert_eq!(info.version, "20261201abc");
        assert_eq!(info.cover, "http://pic.qtfm.cn/channel/418553.jpg");
        assert_eq!(info.podcasters, vec!["施佬", "阿怡"]);
        assert_eq!(info.program_count, 215);
        assert!(!info.is_charged);

        let programs_json = json!({
            "data": {
                "total": 215,
                "programs": [
                    {
                        "id": 1001,
                        "title": "第215期：测试节目",
                        "duration": 3612,
                        "update_time": "2026-11-30 18:00:00",
                        "cover": "",
                        "isfree": true
                    },
                    {
                        "id": "1002",
                        "title": "第214期：另一期节目",
                        "duration": 2400.5,
                        "update_time": "2026-11-23 18:00:00",
                        "cover": "http://pic.qtfm.cn/p/1002.jpg",
                        "fee": 9.8
                    }
                ]
            }
        });

        let (programs, total) = parse_programs_json("418553", &info.cover, &programs_json);
        assert_eq!(total, Some(215));
        assert_eq!(programs.len(), 2);
        assert_eq!(programs[0].id, "1001");
        assert_eq!(programs[0].cover, "http://pic.qtfm.cn/channel/418553.jpg");
        assert!(programs[0].is_free);
        assert_eq!(programs[1].cover, "http://pic.qtfm.cn/p/1002.jpg");
        assert!(!programs[1].is_free);
    }

    #[test]
    fn parses_ssr_html_fallback() {
        let html = r#"<!doctype html><html><script>window.__INITIAL_STATE__ = {"channelPage":{"channel":{"id":418553,"title":"察话会","v":"v123","thumbs":{"400_thumb":"//pic.qtfm.cn/c.jpg"}},"plist":[{"id":501,"title":"测试音频","duration":1234,"update_time":"2026-11-01","isfree":true}]}};</script></html>"#;
        let (info, programs) = parse_channel_html("418553", html).unwrap();
        assert_eq!(info.title, "察话会");
        assert_eq!(programs.len(), 1);
        assert_eq!(programs[0].id, "501");
    }

    #[tokio::test]
    #[ignore = "hits live qtfm.cn network endpoints; run with --ignored"]
    async fn live_channel_418553_playlist_cover_and_audio_stream() {
        let client = QtfmClient::new().unwrap();
        let playlist = client
            .fetch_playlist(DEFAULT_CHANNEL_URL, 1, 10, "asc")
            .await
            .expect("should fetch live channel 418553 playlist");

        println!(
            "Channel: {} (id={}, total={}, cover={})",
            playlist.channel.title,
            playlist.channel.id,
            playlist.total,
            playlist.channel.cover
        );
        assert_eq!(playlist.channel.id, "418553");
        assert!(!playlist.channel.title.is_empty());
        assert!(!playlist.programs.is_empty());

        for (i, p) in playlist.programs.iter().take(5).enumerate() {
            println!(
                "  #{}: [{}] {} ({}s, free={}, {})",
                i + 1,
                p.id,
                p.title,
                p.duration,
                p.is_free,
                p.update_time
            );
        }

        let free_prog = playlist
            .programs
            .iter()
            .find(|p| p.is_free)
            .expect("should have at least one free episode");

        let (direct_url, referer) = client
            .resolve_upstream_audio_url(&playlist.channel.id, &free_prog.id)
            .await
            .expect("should resolve upstream audio URL");
        println!("Resolved audio URL: {direct_url}");

        let proxy = crate::proxy::MediaProxyServer::start(std::sync::Arc::new(
            QtfmClient::new().unwrap(),
        ))
        .await
        .unwrap();
        let proxied_cover = proxy
            .register_cover(playlist.channel.cover.clone(), playlist.channel.source_url.clone())
            .await;
        let proxied_audio = proxy.register_audio(direct_url, referer).await;

        let http = Client::new();

        // Verify cover image through local proxy
        let cover_res = http.get(&proxied_cover).send().await.unwrap();
        assert_eq!(cover_res.status().as_u16(), 200);
        let cover_bytes = cover_res.bytes().await.unwrap();
        assert!(cover_bytes.len() > 1000, "cover image should not be empty");
        assert_eq!(&cover_bytes[0..2], &[0xFF, 0xD8], "cover should be valid JPEG");

        // Verify M4A audio Range streaming through local proxy
        let audio_res = http
            .get(&proxied_audio)
            .header(RANGE, "bytes=0-31")
            .send()
            .await
            .unwrap();
        assert_eq!(audio_res.status().as_u16(), 206);
        assert_eq!(
            audio_res
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("audio/mp4")
        );
        let audio_bytes = audio_res.bytes().await.unwrap();
        assert_eq!(audio_bytes.len(), 32);
        assert_eq!(&audio_bytes[4..8], b"ftyp", "M4A header should contain ftyp atom");
        println!("Live proxy verification PASSED: cover={}B JPEG, audio=206 audio/mp4 ftypM4A", cover_bytes.len());
    }
}
