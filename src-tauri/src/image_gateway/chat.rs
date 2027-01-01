//! Per-request limits for HTTP Responses. Do not replay model or tool calls here.
use super::*;
use axum::{
    body::{Body, Bytes},
    http::header,
    response::{IntoResponse, Response},
};
use std::{io::Write, sync::mpsc, time::SystemTime};
use tokio::time::{Instant, timeout, timeout_at};

#[derive(Clone)]
pub(super) struct Policy {
    pub headers: Duration,
    pub first: Duration,
    pub idle: Duration,
    pub log: Option<mpsc::SyncSender<String>>,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            headers: Duration::from_secs(60),
            first: Duration::from_secs(90),
            idle: Duration::from_secs(120),
            log: None,
        }
    }
}

impl Policy {
    pub fn logged(dir: &Path) -> Self {
        // A full queue or a disk error must never stall a response.
        let path = dir.join("gateway-chat.log");
        let (tx, rx) = mpsc::sync_channel::<String>(128);
        let writer = std::thread::Builder::new()
            .name("chat-log".into())
            .spawn(move || {
                for line in rx {
                    if fs::metadata(&path).is_ok_and(|m| m.len() >= 1024 * 1024)
                        && fs::rename(&path, path.with_extension("log.1")).is_err()
                    {
                        continue;
                    }
                    if let Ok(mut file) =
                        fs::OpenOptions::new().create(true).append(true).open(&path)
                    {
                        let _ = writeln!(file, "{line}");
                    }
                }
            });
        Self {
            log: writer.ok().map(|_| tx),
            ..Self::default()
        }
    }
}

#[derive(Debug)]
pub(super) struct Deadline(pub &'static str);
impl std::fmt::Display for Deadline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Deadline {}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Cancelled,
    HeadersTimeout,
    ConnectError,
    SendError,
    HttpError,
    FirstTimeout,
    IdleTimeout,
    ReadError,
    EarlyEof,
    EventError,
    Completed,
    Done,
    Finished,
}

struct Trace {
    monitor: proxy::Monitor,
    policy: Policy,
    start: Instant,
    headers: Option<Instant>,
    status: Option<u16>,
    first: Option<Instant>,
    last: Option<Instant>,
    reason: Outcome,
    sample: analytics::Sample,
}

impl Drop for Trace {
    fn drop(&mut self) {
        let ms = |at: Instant| at.duration_since(self.start).as_millis();
        let record = json!({
            "end_unix_ms": SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_millis(),
            "status": self.status,
            "headers_ms": self.headers.map(ms),
            "first_ms": self.first.map(ms),
            "last_ms": self.last.map(ms),
            "duration_ms": self.start.elapsed().as_millis(),
            "reason": self.reason,
        });
        if let Some(log) = &self.policy.log {
            let _ = log.try_send(record.to_string());
        }
        if let Ok(mut activity) = self.monitor.lock() {
            activity.in_flight -= 1;
            if !matches!(
                self.reason,
                Outcome::Cancelled | Outcome::Completed | Outcome::Done | Outcome::Finished
            ) {
                activity.failures += 1;
            }
            self.sample.record = record.clone();
            if let Some(router) = &activity.standby {
                router.observe(&self.sample);
            }
            if let Some(tx) = &activity.telemetry {
                let _ = tx.try_send(std::mem::take(&mut self.sample));
            }
            activity.last_chat = Some(record);
        }
    }
}

pub(super) struct Reply {
    pub response: reqwest::Response,
    trace: Trace,
    events: Option<Events>,
    json: Option<Vec<u8>>,
    deadline: Instant,
}

pub(super) async fn send(
    request: reqwest::RequestBuilder,
    monitor: &proxy::Monitor,
) -> Result<Reply> {
    let (client, request) = request.build_split();
    let request = request.context("无法构建对话请求")?;
    let policy = {
        let mut activity = monitor.lock().unwrap();
        activity.requests += 1;
        activity.in_flight += 1;
        activity.policy.clone()
    };
    let mut trace = Trace {
        sample: analytics::Sample::new(&request),
        monitor: monitor.clone(),
        policy,
        start: Instant::now(),
        headers: None,
        status: None,
        first: None,
        last: None,
        reason: Outcome::Cancelled,
    };
    let response = match timeout(trace.policy.headers, client.execute(request)).await {
        Err(_) => {
            trace.reason = Outcome::HeadersTimeout;
            trace.status = Some(504);
            return Err(Deadline("等待对话响应头超时").into());
        }
        Ok(Err(e)) => {
            trace.status = Some(502);
            trace.reason = if e.is_connect() {
                Outcome::ConnectError
            } else {
                Outcome::SendError
            };
            anyhow::bail!("无法连接原对话服务");
        }
        Ok(Ok(response)) => response,
    };
    let now = Instant::now();
    trace.headers = Some(now);
    trace.status = Some(response.status().as_u16());
    if !response.status().is_success() {
        trace.reason = Outcome::HttpError;
    }
    let events = response.status().is_success()
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next())
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream"));
    Ok(Reply {
        deadline: now + trace.policy.first,
        response,
        json: (!events && trace.reason != Outcome::HttpError).then(Vec::new),
        trace,
        events: events.then(Events::default),
    })
}

impl Drop for Reply {
    fn drop(&mut self) {
        if let Some(buf) = &self.json {
            self.trace.sample.response(buf);
        }
    }
}

impl Reply {
    pub fn is_stream(&self) -> bool {
        self.events.is_some()
    }

    pub async fn chunk(&mut self) -> Result<Option<Bytes>> {
        let t = &mut self.trace;
        // Do not let pings after a terminal error keep the failed turn alive.
        if t.reason == Outcome::EventError {
            return Ok(None);
        }
        // A stream of immediately ready heartbeats must also respect the deadline.
        if Instant::now() < self.deadline
            && let Ok(result) = timeout_at(self.deadline, self.response.chunk()).await
        {
            let chunk = result.map_err(|_| {
                t.reason = Outcome::ReadError;
                anyhow::anyhow!("对话流已断开")
            })?;
            let Some(bytes) = chunk else {
                if t.reason == Outcome::Cancelled {
                    t.reason = if self.events.is_some() {
                        Outcome::EarlyEof
                    } else {
                        Outcome::Finished
                    };
                }
                return Ok(None);
            };
            if let Some(buf) = &mut self.json {
                if buf.len() + bytes.len() <= 1024 * 1024 {
                    buf.extend_from_slice(&bytes);
                } else {
                    self.json = None;
                }
            }
            let progress = match &mut self.events {
                Some(events) => events.observe(&bytes, &mut t.reason, &mut t.sample),
                None => t.reason != Outcome::HttpError && !bytes.is_empty(),
            };
            if progress {
                let now = Instant::now();
                t.first.get_or_insert(now);
                t.last = Some(now);
                self.deadline = now + t.policy.idle;
            }
            if self.events.is_none()
                && t.reason == Outcome::Cancelled
                && self.response.content_length() == Some(0)
            {
                t.reason = Outcome::Finished;
            }
            return Ok(Some(bytes));
        }
        if t.first.is_none() {
            t.reason = Outcome::FirstTimeout;
            Err(Deadline("等待对话首个有效事件超时").into())
        } else {
            t.reason = Outcome::IdleTimeout;
            Err(Deadline("对话流长时间没有有效进展").into())
        }
    }

    pub fn forward(mut self) -> Response {
        let status = self.response.status();
        let mut headers = std::mem::take(self.response.headers_mut());
        proxy::strip(&mut headers, false);
        // Poll through EOF even for fixed-size SSE, and allow a terminal
        // failure event to close a stream that has trailing heartbeats.
        if self.is_stream() {
            headers.remove(header::CONTENT_LENGTH);
        }
        let stream = futures_util::stream::try_unfold(self, |mut reply| async move {
            Ok::<_, anyhow::Error>(reply.chunk().await?.map(|bytes| (bytes, reply)))
        });
        (status, headers, Body::from_stream(stream)).into_response()
    }
}

// Observe complete SSE records without re-encoding or delaying passthrough bytes.
// Limit the observer's copy independently of the size of the forwarded response.
#[derive(Default)]
struct Events {
    line: Vec<u8>,
    data: Vec<u8>,
    skip: bool,
    cr: bool,
}

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
}

pub(super) fn heartbeat(kind: &str) -> bool {
    matches!(
        kind.strip_prefix("response.").unwrap_or(kind),
        "ping" | "heartbeat" | "keepalive" | "keep_alive" | "keep-alive"
    )
}

impl Events {
    fn observe(
        &mut self,
        bytes: &[u8],
        reason: &mut Outcome,
        sample: &mut analytics::Sample,
    ) -> bool {
        let mut progress = false;
        for &b in bytes {
            let was_cr = self.cr;
            self.cr = b == b'\r';
            if b == b'\n' && was_cr {
                continue;
            }
            if !matches!(b, b'\r' | b'\n') {
                if !self.skip && self.line.len() + self.data.len() < 1024 * 1024 {
                    self.line.push(b);
                } else {
                    self.skip = true;
                    // Remember the line is nonempty until its delimiter.
                    if self.line.is_empty() {
                        self.line.push(b);
                    }
                }
                continue;
            }
            if self.line.is_empty() {
                if !self.skip && !self.data.is_empty() {
                    progress |= self.record(reason, sample);
                }
                self.skip = false;
                self.data.clear();
            } else if let Some(data) = self.line.strip_prefix(b"data:") {
                if !self.data.is_empty() {
                    self.data.push(b'\n');
                }
                self.data
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
            }
            self.line.clear();
        }
        progress
    }

    fn record(&self, reason: &mut Outcome, sample: &mut analytics::Sample) -> bool {
        if self.data == b"[DONE]" {
            if *reason == Outcome::Cancelled {
                *reason = Outcome::Done;
            }
            return true;
        }
        let Ok(event) = serde_json::from_slice::<Event>(&self.data) else {
            return false;
        };
        if matches!(
            event.kind,
            "response.created"
                | "response.completed"
                | "response.incomplete"
                | "response.failed"
                | "response.usage"
        ) {
            sample.response(&self.data);
        }
        match event.kind {
            "response.completed" => *reason = Outcome::Completed,
            "error" | "response.failed" | "response.incomplete" => *reason = Outcome::EventError,
            "response.created" | "response.queued" | "response.in_progress" => return false,
            kind => return kind.starts_with("response.") && !heartbeat(kind),
        }
        true
    }
}
