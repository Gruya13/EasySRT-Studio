use anyhow::{anyhow, Context, Result};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock, Weak};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;

const MAX_REGISTERED_ENTRIES: usize = 16;
const MAX_TEMP_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_CONCURRENT_STREAMS: usize = 32;
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const HTTP_HEADER_TIMEOUT: Duration = Duration::from_secs(5);
const STREAM_WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const STREAM_CHUNK_BYTES: usize = 64 * 1024;

struct TempCleanupGuard(Option<PathBuf>);

impl TempCleanupGuard {
    fn new(path: PathBuf, active: bool) -> Self {
        Self(if active { Some(path) } else { None })
    }

    fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for TempCleanupGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

struct RegisteredMedia {
    media_id: String,
    source_canonical: PathBuf,
    source_len: u64,
    source_mtime_secs: u64,
    serve_path: PathBuf,
    mime_type: String,
    byte_length: u64,
    is_temp: bool,
}

impl Drop for RegisteredMedia {
    fn drop(&mut self) {
        if self.is_temp {
            let _ = std::fs::remove_file(&self.serve_path);
        }
    }
}

struct MediaServerInner {
    listener_port: Mutex<Option<u16>>,
    session_token: String,
    entries: RwLock<Vec<Arc<RegisteredMedia>>>,
}

/// Ephemeral localhost (`127.0.0.1`) HTTP/1.1 byte-range streaming server managed in Tauri state.
///
/// Serves approved media files and Xing-indexed temporary remuxes over loopback HTTP with full
/// `Accept-Ranges: bytes` / `206 Partial Content` support so WebKitGTK's GStreamer `playbin3`
/// performs reliable seeking without `blob:` buffer eviction or full-file IPC copies.
#[derive(Clone)]
pub struct MediaServerState {
    inner: Arc<MediaServerInner>,
}

impl Default for MediaServerState {
    fn default() -> Self {
        let session_token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        Self {
            inner: Arc::new(MediaServerInner {
                listener_port: Mutex::new(None),
                session_token,
                entries: RwLock::new(Vec::new()),
            }),
        }
    }
}

impl MediaServerState {
    /// Ensures the loopback HTTP server is bound to `127.0.0.1:<ephemeral_port>` and accepting
    /// connections, returning the bound port.
    pub async fn ensure_started(&self) -> Result<u16> {
        let mut guard = self.inner.listener_port.lock().await;
        if let Some(port) = *guard {
            return Ok(port);
        }

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("Failed to bind loopback media streaming server")?;
        let port = listener
            .local_addr()
            .context("Failed to read bound port for loopback media server")?
            .port();
        *guard = Some(port);

        let weak_inner = Arc::downgrade(&self.inner);
        tokio::spawn(async move {
            run_accept_loop(listener, weak_inner, port).await;
        });

        tracing::info!("Loopback media streaming server listening on 127.0.0.1:{port}");
        Ok(port)
    }

    /// Returns a previously registered `(stream_url, mime_type, byte_length)` when the source
    /// file's canonical path, size, and mtime match and the backing file still exists on disk.
    pub async fn lookup_cached(
        &self,
        canonical_path: &Path,
        source_len: u64,
        source_mtime_secs: u64,
    ) -> Result<Option<(String, String, u64)>> {
        let port = {
            let guard = self.inner.listener_port.lock().await;
            *guard
        };
        let Some(port) = port else {
            return Ok(None);
        };

        let found = {
            let entries = self
                .inner
                .entries
                .read()
                .map_err(|_| anyhow!("Media server registry lock poisoned"))?;
            entries
                .iter()
                .rev()
                .find(|entry| {
                    entry.source_canonical == canonical_path
                        && entry.source_len == source_len
                        && entry.source_mtime_secs == source_mtime_secs
                        && entry.serve_path.is_file()
                })
                .cloned()
        };

        Ok(found.map(|entry| {
            (
                self.build_stream_url(port, &entry.media_id),
                entry.mime_type.clone(),
                entry.byte_length,
            )
        }))
    }

    /// Registers a file (original media or temporary Xing-remuxed/transcoded file) for HTTP range
    /// streaming and returns `(stream_url, mime_type, byte_length)`.
    pub async fn register_file(
        &self,
        source_canonical: PathBuf,
        source_len: u64,
        source_mtime_secs: u64,
        serve_path: PathBuf,
        mime_type: String,
        is_temp: bool,
    ) -> Result<(String, String, u64)> {
        let mut cleanup_guard = TempCleanupGuard::new(serve_path.clone(), is_temp);
        let meta = std::fs::metadata(&serve_path).with_context(|| {
            format!(
                "Failed to inspect media stream file {}",
                serve_path.display()
            )
        })?;
        let byte_length = meta.len();
        let port = self.ensure_started().await?;
        let media_id = uuid::Uuid::new_v4().simple().to_string();

        let entry = Arc::new(RegisteredMedia {
            media_id: media_id.clone(),
            source_canonical,
            source_len,
            source_mtime_secs,
            serve_path,
            mime_type: mime_type.clone(),
            byte_length,
            is_temp,
        });

        let evicted = {
            let mut entries = self
                .inner
                .entries
                .write()
                .map_err(|_| anyhow!("Media server registry lock poisoned"))?;
            cleanup_guard.disarm();
            entries.push(entry);

            let mut evicted = Vec::new();
            while entries.len() > MAX_REGISTERED_ENTRIES {
                evicted.push(entries.remove(0));
            }

            let mut temp_bytes: u64 = entries
                .iter()
                .filter(|e| e.is_temp)
                .map(|e| e.byte_length)
                .fold(0u64, u64::saturating_add);
            while temp_bytes > MAX_TEMP_CACHE_BYTES {
                let temp_count = entries.iter().filter(|e| e.is_temp).count();
                if temp_count <= 1 {
                    break;
                }
                if let Some(pos) = entries.iter().position(|e| e.is_temp) {
                    let removed = entries.remove(pos);
                    temp_bytes = temp_bytes.saturating_sub(removed.byte_length);
                    evicted.push(removed);
                } else {
                    break;
                }
            }
            evicted
        };
        drop(evicted);

        Ok((
            self.build_stream_url(port, &media_id),
            mime_type,
            byte_length,
        ))
    }

    fn build_stream_url(&self, port: u16, media_id: &str) -> String {
        format!(
            "http://127.0.0.1:{}/media/{}/{}",
            port, self.inner.session_token, media_id
        )
    }
}

async fn run_accept_loop(
    listener: TcpListener,
    weak_inner: Weak<MediaServerInner>,
    bound_port: u16,
) {
    let semaphore = Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_STREAMS));
    loop {
        tokio::select! {
            accept_res = listener.accept() => {
                match accept_res {
                    Ok((stream, _addr)) => {
                        let Some(inner) = weak_inner.upgrade() else {
                            break;
                        };
                        let Ok(permit) = Arc::clone(&semaphore).try_acquire_owned() else {
                            tracing::warn!("Loopback media server saturated ({MAX_CONCURRENT_STREAMS} concurrent streams); dropping connection");
                            drop(stream);
                            continue;
                        };
                        tokio::spawn(async move {
                            let _permit = permit;
                            if let Err(err) = handle_connection(stream, inner, bound_port).await {
                                if !is_disconnect_error(&err) {
                                    tracing::debug!("Media stream connection ended with error: {err:#}");
                                }
                            }
                        });
                    }
                    Err(err) => {
                        tracing::warn!("Loopback media server accept error: {err}");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(250)) => {
                if weak_inner.strong_count() == 0 {
                    break;
                }
            }
        }
    }
}

fn is_disconnect_error(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .map(|ioe| {
                matches!(
                    ioe.kind(),
                    ErrorKind::BrokenPipe
                        | ErrorKind::ConnectionReset
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::UnexpectedEof
                )
            })
            .unwrap_or(false)
    })
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.eq_ignore_ascii_case("tauri://localhost")
        || trimmed.eq_ignore_ascii_case("http://tauri.localhost")
        || trimmed.eq_ignore_ascii_case("https://tauri.localhost")
    {
        return true;
    }

    if cfg!(debug_assertions) {
        if trimmed.eq_ignore_ascii_case("http://localhost") {
            return true;
        }
        if let Some(prefix) = trimmed.get(..17) {
            if prefix.eq_ignore_ascii_case("http://localhost:") {
                let port_part = &trimmed[17..];
                return !port_part.is_empty()
                    && port_part.len() <= 5
                    && port_part.bytes().all(|b| b.is_ascii_digit())
                    && port_part.parse::<u16>().is_ok_and(|p| p > 0);
            }
        }
    }

    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeParseResult {
    Partial(u64, u64),
    Unsatisfiable,
}

/// Parses an HTTP `Range` header value (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
/// Multi-range requests and malformed bounds return `RangeParseResult::Unsatisfiable`.
pub fn parse_byte_range(header: &str, total_len: u64) -> RangeParseResult {
    if total_len == 0 {
        return RangeParseResult::Unsatisfiable;
    }

    let trimmed = header.trim();
    let Some(prefix) = trimmed.get(..6) else {
        return RangeParseResult::Unsatisfiable;
    };
    if !prefix.eq_ignore_ascii_case("bytes=") {
        return RangeParseResult::Unsatisfiable;
    }

    let spec = trimmed[6..].trim();
    if spec.is_empty() || spec.contains(',') {
        return RangeParseResult::Unsatisfiable;
    }

    let Some((start_raw, end_raw)) = spec.split_once('-') else {
        return RangeParseResult::Unsatisfiable;
    };
    let start_str = start_raw.trim();
    let end_str = end_raw.trim();

    if start_str.is_empty() {
        if end_str.is_empty() || !end_str.bytes().all(|b| b.is_ascii_digit()) {
            return RangeParseResult::Unsatisfiable;
        }
        let Ok(suffix) = end_str.parse::<u64>() else {
            return RangeParseResult::Unsatisfiable;
        };
        if suffix == 0 {
            return RangeParseResult::Unsatisfiable;
        }
        let start = total_len.saturating_sub(suffix);
        return RangeParseResult::Partial(start, total_len - 1);
    }

    if !start_str.bytes().all(|b| b.is_ascii_digit()) {
        return RangeParseResult::Unsatisfiable;
    }
    let Ok(start) = start_str.parse::<u64>() else {
        return RangeParseResult::Unsatisfiable;
    };
    if start >= total_len {
        return RangeParseResult::Unsatisfiable;
    }

    if end_str.is_empty() {
        return RangeParseResult::Partial(start, total_len - 1);
    }

    if !end_str.bytes().all(|b| b.is_ascii_digit()) {
        return RangeParseResult::Unsatisfiable;
    }
    let Ok(end) = end_str.parse::<u64>() else {
        return RangeParseResult::Unsatisfiable;
    };
    if start > end {
        return RangeParseResult::Unsatisfiable;
    }

    RangeParseResult::Partial(start, end.min(total_len - 1))
}

async fn read_http_headers(stream: &mut TcpStream) -> Result<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    tokio::time::timeout(HTTP_HEADER_TIMEOUT, async {
        loop {
            let n = stream.read(&mut chunk).await?;
            if n == 0 {
                if buf.is_empty() {
                    return Err(std::io::Error::new(
                        ErrorKind::UnexpectedEof,
                        "Client closed connection before sending request",
                    ));
                }
                break;
            }
            if buf.len() + n > MAX_HTTP_HEADER_BYTES {
                return Err(std::io::Error::new(
                    ErrorKind::InvalidData,
                    "HTTP request headers exceeded 16 KiB limit",
                ));
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        Ok::<(), std::io::Error>(())
    })
    .await
    .map_err(|_| anyhow!("Timed out waiting for HTTP request headers"))??;

    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn write_all_timed(stream: &mut TcpStream, data: &[u8]) -> Result<()> {
    tokio::time::timeout(STREAM_WRITE_TIMEOUT, stream.write_all(data))
        .await
        .map_err(|_| anyhow!("Timed out writing to loopback media stream"))??;
    Ok(())
}

async fn flush_timed(stream: &mut TcpStream) -> Result<()> {
    tokio::time::timeout(STREAM_WRITE_TIMEOUT, stream.flush())
        .await
        .map_err(|_| anyhow!("Timed out flushing loopback media stream"))??;
    Ok(())
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: &str,
    extra_headers: &str,
) -> Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\n{extra_headers}Content-Length: 0\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
    );
    write_all_timed(stream, response.as_bytes()).await?;
    flush_timed(stream).await?;
    Ok(())
}

async fn handle_connection(
    mut stream: TcpStream,
    inner: Arc<MediaServerInner>,
    bound_port: u16,
) -> Result<()> {
    let raw_headers = read_http_headers(&mut stream).await?;
    let mut lines = raw_headers.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next().unwrap_or("");
    let raw_target = req_parts.next().unwrap_or("");

    let mut host_header: Option<String> = None;
    let mut duplicate_host = false;
    let mut range_header: Option<String> = None;
    let mut duplicate_range = false;
    let mut origin_header: Option<String> = None;
    let mut duplicate_origin = false;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            let hdr_name = name.trim();
            if hdr_name.eq_ignore_ascii_case("host") {
                if host_header.is_some() {
                    duplicate_host = true;
                } else {
                    host_header = Some(val.trim().to_string());
                }
            } else if hdr_name.eq_ignore_ascii_case("range") {
                if range_header.is_some() {
                    duplicate_range = true;
                } else {
                    range_header = Some(val.trim().to_string());
                }
            } else if hdr_name.eq_ignore_ascii_case("origin") {
                if origin_header.is_some() {
                    duplicate_origin = true;
                } else {
                    origin_header = Some(val.trim().to_string());
                }
            }
        }
    }

    let expected_host = format!("127.0.0.1:{bound_port}");
    let valid_host = !duplicate_host
        && host_header
            .as_deref()
            .is_some_and(|host| host.eq_ignore_ascii_case(&expected_host));

    if !valid_host
        || duplicate_origin
        || origin_header
            .as_deref()
            .is_some_and(|origin| !is_allowed_origin(origin))
    {
        return write_simple_response(&mut stream, "403 Forbidden", "").await;
    }

    if method != "GET" && method != "HEAD" {
        return write_simple_response(
            &mut stream,
            "405 Method Not Allowed",
            "Allow: GET, HEAD\r\n",
        )
        .await;
    }

    let path = raw_target.split('?').next().unwrap_or(raw_target);
    let Some(rest) = path.strip_prefix("/media/") else {
        return write_simple_response(&mut stream, "404 Not Found", "").await;
    };
    let Some((token, media_id)) = rest.split_once('/') else {
        return write_simple_response(&mut stream, "404 Not Found", "").await;
    };
    if media_id.is_empty()
        || media_id.contains('/')
        || !constant_time_eq(token.as_bytes(), inner.session_token.as_bytes())
    {
        return write_simple_response(&mut stream, "404 Not Found", "").await;
    }

    let entry = {
        let entries = inner
            .entries
            .read()
            .map_err(|_| anyhow!("Media server registry lock poisoned"))?;
        entries.iter().find(|e| e.media_id == media_id).cloned()
    };

    let Some(entry) = entry else {
        return write_simple_response(&mut stream, "404 Not Found", "").await;
    };

    let mut file = match tokio::fs::File::open(&entry.serve_path).await {
        Ok(f) => f,
        Err(_) => {
            return write_simple_response(&mut stream, "404 Not Found", "").await;
        }
    };
    let total_len = file
        .metadata()
        .await
        .map(|m| m.len())
        .unwrap_or(entry.byte_length);

    let (status_line, start, end, content_range_hdr) = if duplicate_range {
        return write_simple_response(
            &mut stream,
            "416 Range Not Satisfiable",
            &format!("Content-Range: bytes */{total_len}\r\nAccept-Ranges: bytes\r\n"),
        )
        .await;
    } else {
        match range_header {
            Some(ref hdr) => match parse_byte_range(hdr, total_len) {
                RangeParseResult::Partial(start, end) => (
                    "206 Partial Content",
                    start,
                    end,
                    format!("Content-Range: bytes {start}-{end}/{total_len}\r\n"),
                ),
                RangeParseResult::Unsatisfiable => {
                    return write_simple_response(
                        &mut stream,
                        "416 Range Not Satisfiable",
                        &format!("Content-Range: bytes */{total_len}\r\nAccept-Ranges: bytes\r\n"),
                    )
                    .await;
                }
            },
            None => {
                let end = total_len.saturating_sub(1);
                ("200 OK", 0, end, String::new())
            }
        }
    };

    let content_len = if total_len == 0 {
        0
    } else {
        end.saturating_sub(start) + 1
    };

    let headers = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\n{content_range_hdr}Content-Length: {content_len}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        entry.mime_type
    );
    write_all_timed(&mut stream, headers.as_bytes()).await?;

    if method == "GET" && content_len > 0 {
        file.seek(std::io::SeekFrom::Start(start)).await?;
        let mut remaining = content_len;
        let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
        while remaining > 0 {
            let to_read = (remaining as usize).min(buf.len());
            let n = file.read(&mut buf[..to_read]).await?;
            if n == 0 {
                break;
            }
            write_all_timed(&mut stream, &buf[..n]).await?;
            remaining -= n as u64;
        }
    }

    flush_timed(&mut stream).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_byte_range_handles_standard_suffix_and_invalid_ranges() {
        assert_eq!(
            parse_byte_range("bytes=0-99", 1000),
            RangeParseResult::Partial(0, 99)
        );
        assert_eq!(
            parse_byte_range("BYTES=500-", 1000),
            RangeParseResult::Partial(500, 999)
        );
        assert_eq!(
            parse_byte_range("bytes=900-5000", 1000),
            RangeParseResult::Partial(900, 999)
        );
        assert_eq!(
            parse_byte_range("bytes=-120", 1000),
            RangeParseResult::Partial(880, 999)
        );
        assert_eq!(
            parse_byte_range("bytes=-2000", 1000),
            RangeParseResult::Partial(0, 999)
        );

        assert_eq!(
            parse_byte_range("bytes=1000-", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=50-10", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=-0", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=0-10, 20-30", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("items=0-10", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=0-1", 0),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=+0-10", 1000),
            RangeParseResult::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=-+10", 1000),
            RangeParseResult::Unsatisfiable
        );
    }

    #[test]
    fn is_allowed_origin_accepts_tauri_and_localhost_dev_and_rejects_third_party() {
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(is_allowed_origin("http://tauri.localhost"));
        assert!(is_allowed_origin("https://tauri.localhost"));
        if cfg!(debug_assertions) {
            assert!(is_allowed_origin("http://localhost"));
            assert!(is_allowed_origin("http://localhost:1420"));
        } else {
            assert!(!is_allowed_origin("http://localhost"));
            assert!(!is_allowed_origin("http://localhost:1420"));
        }

        assert!(!is_allowed_origin("null"));
        assert!(!is_allowed_origin("https://evil.com"));
        assert!(!is_allowed_origin("http://127.0.0.1:9999"));
        assert!(!is_allowed_origin("http://localhost:0"));
        assert!(!is_allowed_origin("http://localhost:1420/evil"));
        assert!(!is_allowed_origin("http://localhost@evil.com"));
    }

    async fn send_raw_http_request(host_port: &str, raw_request: &str) -> (String, Vec<u8>) {
        let mut stream = TcpStream::connect(host_port).await.unwrap();
        stream.write_all(raw_request.as_bytes()).await.unwrap();

        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.unwrap();
        let split_pos = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let hdrs = String::from_utf8_lossy(&raw[..split_pos]).into_owned();
        let body = raw[split_pos + 4..].to_vec();
        (hdrs, body)
    }

    async fn send_http_request(
        url: &str,
        method: &str,
        extra_headers: &[(&str, &str)],
    ) -> (String, Vec<u8>) {
        let rest = url.strip_prefix("http://").unwrap();
        let (host_port, path) = rest.split_once('/').unwrap();
        let mut req = format!("{method} /{path} HTTP/1.1\r\nHost: {host_port}\r\n");
        for (name, value) in extra_headers {
            req.push_str(&format!("{name}: {value}\r\n"));
        }
        req.push_str("Connection: close\r\n\r\n");
        send_raw_http_request(host_port, &req).await
    }

    #[tokio::test]
    async fn loopback_media_server_serves_full_head_partial_416_404_dedup_and_cleans_temp() {
        let temp_dir =
            std::env::temp_dir().join(format!("easysrt_media_srv_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let payload: Vec<u8> = (0..128u8).collect();
        let file1 = temp_dir.join("clip1.mp3");
        std::fs::write(&file1, &payload).unwrap();

        let server = MediaServerState::default();
        let (url1, mime1, len1) = server
            .register_file(
                file1.clone(),
                128,
                100,
                file1.clone(),
                "audio/mpeg".to_string(),
                true,
            )
            .await
            .unwrap();
        assert_eq!(mime1, "audio/mpeg");
        assert_eq!(len1, 128);

        // Cache hit for identical source metadata
        let cached = server.lookup_cached(&file1, 128, 100).await.unwrap();
        assert_eq!(cached, Some((url1.clone(), "audio/mpeg".to_string(), 128)));

        // Full GET without Origin (<audio>/GStreamer) -> 200 OK
        let (hdrs, body) = send_http_request(&url1, "GET", &[]).await;
        assert!(hdrs.starts_with("HTTP/1.1 200 OK"), "headers: {hdrs}");
        assert!(hdrs.contains("Accept-Ranges: bytes"));
        assert!(hdrs.contains("Content-Length: 128"));
        assert_eq!(body, payload);

        // Allowed Tauri (& localhost dev) Origins -> 200 / 206 even when Range precedes Origin
        let mut allowed_origins = vec!["tauri://localhost", "http://tauri.localhost"];
        if cfg!(debug_assertions) {
            allowed_origins.push("http://localhost:1420");
        }
        for origin in allowed_origins {
            let (hdrs, body) = send_http_request(
                &url1,
                "GET",
                &[("Range", "bytes=0-3"), ("Origin", origin)],
            )
            .await;
            assert!(
                hdrs.starts_with("HTTP/1.1 206 Partial Content"),
                "origin {origin} headers: {hdrs}"
            );
            assert_eq!(body, &payload[0..4]);
        }

        // Disallowed third-party / non-Tauri Origins -> 403 Forbidden
        for bad_origin in ["https://evil.com", "http://127.0.0.1:9999", "null"] {
            let (hdrs, body) =
                send_http_request(&url1, "GET", &[("Origin", bad_origin)]).await;
            assert!(
                hdrs.starts_with("HTTP/1.1 403 Forbidden"),
                "bad origin {bad_origin} headers: {hdrs}"
            );
            assert!(body.is_empty());
        }

        // HEAD -> 200 OK with empty body
        let (hdrs, body) = send_http_request(&url1, "HEAD", &[]).await;
        assert!(hdrs.starts_with("HTTP/1.1 200 OK"));
        assert!(hdrs.contains("Content-Length: 128"));
        assert!(body.is_empty());

        // Unsupported method -> 405 Method Not Allowed
        let (hdrs, body) = send_http_request(&url1, "POST", &[]).await;
        assert!(hdrs.starts_with("HTTP/1.1 405 Method Not Allowed"));
        assert!(hdrs.contains("Allow: GET, HEAD"));
        assert!(body.is_empty());

        // Range GET -> 206 Partial Content
        let (hdrs, body) =
            send_http_request(&url1, "GET", &[("Range", "bytes=10-29")]).await;
        assert!(hdrs.starts_with("HTTP/1.1 206 Partial Content"), "headers: {hdrs}");
        assert!(hdrs.contains("Content-Range: bytes 10-29/128"));
        assert!(hdrs.contains("Content-Length: 20"));
        assert_eq!(body, &payload[10..30]);

        // Unsatisfiable range & duplicate Range headers -> 416
        let (hdrs, body) =
            send_http_request(&url1, "GET", &[("Range", "bytes=99999-")]).await;
        assert!(hdrs.starts_with("HTTP/1.1 416 Range Not Satisfiable"));
        assert!(hdrs.contains("Content-Range: bytes */128"));
        assert!(body.is_empty());

        let (hdrs, body) = send_http_request(
            &url1,
            "GET",
            &[("Range", "bytes=0-9"), ("Range", "bytes=10-19")],
        )
        .await;
        assert!(hdrs.starts_with("HTTP/1.1 416 Range Not Satisfiable"));
        assert!(body.is_empty());

        // Wrong session token -> 404
        let bad_url = url1.replacen("/media/", "/media/wrong", 1);
        let (hdrs, _) = send_http_request(&bad_url, "GET", &[]).await;
        assert!(hdrs.starts_with("HTTP/1.1 404 Not Found"));

        // Register MAX_REGISTERED_ENTRIES (16) more temp files -> evicts file1 and deletes its temp file
        let mut extra_files = Vec::with_capacity(MAX_REGISTERED_ENTRIES);
        for idx in 0..MAX_REGISTERED_ENTRIES {
            let p = temp_dir.join(format!("clip_extra_{idx}.mp3"));
            std::fs::write(&p, &payload).unwrap();
            let _ = server
                .register_file(
                    p.clone(),
                    128,
                    101 + idx as u64,
                    p.clone(),
                    "audio/mpeg".to_string(),
                    true,
                )
                .await
                .unwrap();
            extra_files.push(p);
        }
        assert!(!file1.exists(), "evicted temp file should be deleted on Drop");
        for p in &extra_files {
            assert!(p.exists(), "active entry {} should still exist", p.display());
        }

        // Dropping MediaServerState cleans up remaining temp files
        drop(server);
        for p in &extra_files {
            assert!(!p.exists(), "dropped server should delete {}", p.display());
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn loopback_media_server_enforces_host_header_and_temp_byte_budget() {
        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_media_srv_sec_test_{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let small_file = temp_dir.join("host_check.mp3");
        std::fs::write(&small_file, b"ID3-audio-payload").unwrap();

        let server = MediaServerState::default();
        let (url, _, _) = server
            .register_file(
                small_file.clone(),
                17,
                1,
                small_file.clone(),
                "audio/mpeg".to_string(),
                true,
            )
            .await
            .unwrap();

        let rest = url.strip_prefix("http://").unwrap();
        let (host_port, path) = rest.split_once('/').unwrap();

        // Valid Host: 127.0.0.1:<port> -> 200 OK
        let (hdrs, body) = send_http_request(&url, "GET", &[]).await;
        assert!(hdrs.starts_with("HTTP/1.1 200 OK"), "headers: {hdrs}");
        assert_eq!(body, b"ID3-audio-payload");

        // Missing Host -> 403 Forbidden
        let missing_host_req = format!("GET /{path} HTTP/1.1\r\nConnection: close\r\n\r\n");
        let (hdrs, body) = send_raw_http_request(host_port, &missing_host_req).await;
        assert!(hdrs.starts_with("HTTP/1.1 403 Forbidden"), "missing host: {hdrs}");
        assert!(body.is_empty());

        // Mismatched Host (DNS rebinding attempt) -> 403 Forbidden
        for bad_host in ["evil.com", "localhost:1420", "127.0.0.1:1"] {
            let bad_req = format!(
                "GET /{path} HTTP/1.1\r\nHost: {bad_host}\r\nConnection: close\r\n\r\n"
            );
            let (hdrs, body) = send_raw_http_request(host_port, &bad_req).await;
            assert!(
                hdrs.starts_with("HTTP/1.1 403 Forbidden"),
                "bad host {bad_host}: {hdrs}"
            );
            assert!(body.is_empty());
        }

        // Duplicate Host header -> 403 Forbidden
        let dup_req = format!(
            "GET /{path} HTTP/1.1\r\nHost: {host_port}\r\nHost: {host_port}\r\nConnection: close\r\n\r\n"
        );
        let (hdrs, body) = send_raw_http_request(host_port, &dup_req).await;
        assert!(hdrs.starts_with("HTTP/1.1 403 Forbidden"), "dup host: {hdrs}");
        assert!(body.is_empty());

        // Temp byte-budget eviction: two 300 MiB sparse temp files exceed MAX_TEMP_CACHE_BYTES (512 MiB)
        let big1 = temp_dir.join("big1.mp3");
        let big2 = temp_dir.join("big2.mp3");
        {
            let f1 = std::fs::File::create(&big1).unwrap();
            f1.set_len(300 * 1024 * 1024).unwrap();
            let f2 = std::fs::File::create(&big2).unwrap();
            f2.set_len(300 * 1024 * 1024).unwrap();
        }

        server
            .register_file(
                big1.clone(),
                300 * 1024 * 1024,
                2,
                big1.clone(),
                "audio/mpeg".to_string(),
                true,
            )
            .await
            .unwrap();
        assert!(big1.exists());

        server
            .register_file(
                big2.clone(),
                300 * 1024 * 1024,
                3,
                big2.clone(),
                "audio/mpeg".to_string(),
                true,
            )
            .await
            .unwrap();

        assert!(
            !small_file.exists(),
            "oldest temp file should be evicted and deleted under MAX_TEMP_CACHE_BYTES"
        );
        assert!(
            !big1.exists(),
            "older 300 MiB temp file should be evicted and deleted when total exceeds 512 MiB"
        );
        assert!(
            big2.exists(),
            "newest 300 MiB temp file should remain cached"
        );

        drop(server);
        assert!(!big2.exists());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
