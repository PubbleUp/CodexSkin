//! @author PubbleUp
//! Keep only metering fields. The bounded queue never holds message bodies.
use super::*;
use rusqlite::params;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Seek, SeekFrom},
    sync::mpsc,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub(super) struct Sample {
    pub record: Value,
    pub provider: String,
    pub thread: String,
    turn: String,
    model: String,
    project: String,
    usage: Option<Usage>,
    source: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Usage {
    input: u64,
    output: u64,
    cached: Option<u64>,
    reasoning: Option<u64>,
}
fn label(s: &str) -> String {
    if s.len() <= 160
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:/@+-".contains(&b))
    {
        s.into()
    } else {
        String::new()
    }
}
fn id(s: &str) -> String {
    Uuid::parse_str(s)
        .map(|u| u.to_string())
        .unwrap_or_default()
}
fn val<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn usage(v: &Value) -> Option<Usage> {
    let input = v["input_tokens"].as_u64()?;
    let output = v["output_tokens"].as_u64()?;
    let cached = v["cached_input_tokens"]
        .as_u64()
        .or_else(|| v["input_tokens_details"]["cached_tokens"].as_u64())
        .filter(|c| *c <= input);
    let reasoning = v["reasoning_output_tokens"]
        .as_u64()
        .or_else(|| v["output_tokens_details"]["reasoning_tokens"].as_u64())
        .filter(|c| *c <= output);
    Some(Usage {
        input,
        output,
        cached,
        reasoning,
    })
}
impl Sample {
    pub fn new(req: &reqwest::Request) -> Self {
        let get = |name: &str| {
            req.headers()
                .get(name)
                .and_then(|h| h.to_str().ok())
                .unwrap_or_default()
        };
        let meta: Value = serde_json::from_str(get("x-codex-turn-metadata")).unwrap_or_default();
        let thread = [
            val(&meta, "thread_id"),
            get("session_id"),
            get("session-id"),
            get("x-codex-thread-id"),
        ]
        .into_iter()
        .map(id)
        .find(|s| !s.is_empty())
        .unwrap_or_default();
        Self {
            thread,
            turn: id(val(&meta, "turn_id")),
            provider: req.url().origin().ascii_serialization(),
            source: "gateway".into(),
            ..Default::default()
        }
    }
    pub fn response(&mut self, bytes: &[u8]) {
        #[derive(Deserialize)]
        struct Meter {
            model: Option<String>,
            usage: Option<Value>,
            response: Option<Box<Meter>>,
        }
        if let Ok(m) = serde_json::from_slice::<Meter>(bytes) {
            let m = m.response.as_deref().unwrap_or(&m);
            if let Some(name) = &m.model {
                self.model = label(name)
            }
            if let Some(u) = m.usage.as_ref().and_then(usage) {
                self.usage = Some(u)
            }
        }
    }
}
fn open(dir: &Path) -> Result<Connection> {
    let db = Connection::open(dir.join("usage.sqlite"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS samples(k TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS samples_time ON samples(at);
        CREATE TABLE IF NOT EXISTS cursors(k TEXT PRIMARY KEY, pos INTEGER, meta TEXT);
        CREATE TABLE IF NOT EXISTS preferences(k TEXT PRIMARY KEY,data TEXT);")?;
    Ok(db)
}
fn insert(db: &Connection, key: &str, at: i64, s: &Sample) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO samples VALUES(?1,?2,?3)",
        params![key, at, serde_json::to_string(s)?],
    )?;
    Ok(())
}
pub(super) fn writer(dir: &Path) -> mpsc::SyncSender<Sample> {
    let (tx, rx) = mpsc::sync_channel::<Sample>(256);
    let dir = dir.to_owned();
    let _ = std::thread::Builder::new()
        .name("usage-meter".into())
        .spawn(move || {
            let mut db = None;
            for s in rx {
                if db.is_none() {
                    db = open(&dir).ok()
                }
                if let Some(conn) = db.as_ref()
                    && let Some(at) = s.record["end_unix_ms"].as_i64()
                {
                    let _ = insert(conn, &Uuid::new_v4().to_string(), at, &s);
                }
            }
        });
    tx
}

fn project(raw: &str) -> String {
    raw.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(128)
        .collect()
}
fn time(v: &Value) -> Option<i64> {
    Some(
        (OffsetDateTime::parse(val(v, "timestamp"), &Rfc3339)
            .ok()?
            .unix_timestamp_nanos()
            / 1_000_000) as i64,
    )
}
#[derive(Default, Serialize, Deserialize)]
struct Cursor {
    thread: String,
    turn: String,
    model: String,
    provider: String,
    project: String,
    total: Option<u64>,
}
fn import_one(db: &Connection, path: &Path, key: &str) -> Result<()> {
    let file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let (mut pos, mut meta) = db
        .query_row("SELECT pos,meta FROM cursors WHERE k=?1", [key], |r| {
            Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?))
        })
        .ok()
        .and_then(|(p, m)| Some((p, serde_json::from_str::<Cursor>(&m).ok()?)))
        .filter(|(p, _)| *p <= size)
        .unwrap_or_default();
    if pos == size {
        return Ok(());
    }
    let mut file = BufReader::new(file);
    file.seek(SeekFrom::Start(pos))?;
    let mut line = Vec::new();
    let mut items = Vec::new();
    loop {
        line.clear();
        let len = file.read_until(b'\n', &mut line)?;
        if len == 0 || line.last() != Some(&b'\n') {
            break;
        }
        pos += len as u64;
        let head = String::from_utf8_lossy(&line[..line.len().min(240)]);
        if ![
            "session_meta",
            "turn_context",
            "task_started",
            "token_count",
        ]
        .iter()
        .any(|k| head.contains(k))
        {
            continue;
        }
        let Ok(v) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let p = &v["payload"];
        match val(&v, "type") {
            "session_meta" => {
                meta.thread = id(val(p, "id"));
                meta.provider = label(val(p, "model_provider"));
                meta.project = project(val(p, "cwd"));
            }
            "turn_context" => {
                meta.turn = id(val(p, "turn_id"));
                meta.model = label(val(p, "model"));
                if !val(p, "cwd").is_empty() {
                    meta.project = project(val(p, "cwd"))
                }
            }
            "event_msg" if p["type"] == "task_started" => meta.turn = id(val(p, "turn_id")),
            "event_msg" if p["type"] == "token_count" && !meta.thread.is_empty() => {
                let Some(at) = time(&v) else { continue };
                let info = &p["info"];
                let total = info["total_token_usage"]["total_tokens"].as_u64();
                if total.is_some() && meta.total == total {
                    continue;
                }
                let Some(u) = usage(&info["last_token_usage"]) else {
                    continue;
                };
                meta.total = total;
                let row = Sample {
                    source: "history".into(),
                    provider: meta.provider.clone(),
                    project: meta.project.clone(),
                    thread: meta.thread.clone(),
                    turn: meta.turn.clone(),
                    model: meta.model.clone(),
                    usage: Some(u),
                    record: json!({"end_unix_ms":at,"reason":"usage"}),
                };
                items.push((
                    format!("h:{}:{at}:{}", meta.thread, total.unwrap_or(pos)),
                    at,
                    row,
                ));
            }
            _ => {}
        }
    }
    let tx = db.unchecked_transaction()?;
    for (k, at, s) in items {
        insert(&tx, &k, at, &s)?
    }
    tx.execute(
        "INSERT OR REPLACE INTO cursors VALUES(?1,?2,?3)",
        params![key, pos, serde_json::to_string(&meta)?],
    )?;
    tx.commit()?;
    Ok(())
}

fn history(db: &Connection, home: &Path) -> Result<usize> {
    let mut folders = vec![home.join("sessions"), home.join("archived_sessions")];
    let mut skipped = 0;
    while let Some(dir) = folders.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let t = e.file_type()?;
            let p = e.path();
            if t.is_dir() {
                folders.push(p)
            } else if t.is_file()
                && p.extension().is_some_and(|x| x == "jsonl")
                && let Some(name) = p
                    .file_name()
                    .and_then(|v| v.to_str())
                    .filter(|s| s.starts_with("rollout-"))
            {
                if import_one(db, &p, name).is_err() {
                    skipped += 1
                }
            }
        }
    }
    Ok(skipped)
}
fn field<'a>(line: &'a str, key: &str) -> &'a str {
    line.split_once(key)
        .and_then(|x| x.1.split([' ', '}', ',']).next())
        .unwrap_or_default()
        .trim_matches('"')
}
fn diagnostics(db: &Connection, home: &Path, start: i64) -> Result<()> {
    let logs = crate::session_log::database(home, "logs_").context("无诊断日志")?;
    let mut stmt=logs.prepare("SELECT ts*1000+ts_nanos/1000000,thread_id,feedback_log_body,id FROM logs
       WHERE ts>=?1 AND thread_id IS NOT NULL AND target='codex_http_client::client'
       AND instr(feedback_log_body,'Request completed method=POST ')>0 AND instr(feedback_log_body,'api.path=\"/responses\"')>0
       ORDER BY ts DESC, ts_nanos DESC,id DESC LIMIT 50000")?;
    let mut rows = stmt.query([start / 1000])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let at: i64 = row.get(0)?;
        let thread = id(&row.get::<_, String>(1)?);
        let line: String = row.get(2)?;
        let turn = id(field(&line, "turn_id="));
        if thread.is_empty() || turn.is_empty() {
            continue;
        }
        let Ok(status) = field(&line, " status=").parse::<u16>() else {
            continue;
        };
        let key = format!("d:{at}:{}", row.get::<_, i64>(3)?);
        let sample = Sample {
            source: "http".into(),
            thread,
            turn,
            model: label(field(&line, " model=")),
            record: json!({"end_unix_ms":at,"status":status,"reason":if status>=400{"http_error"}else{"headers"}}),
            ..Default::default()
        };
        items.push((key, at, sample));
    }
    let tx = db.unchecked_transaction()?;
    for (k, at, s) in items {
        insert(&tx, &k, at, &s)?
    }
    tx.commit()?;
    Ok(())
}
fn previous(db: &Connection, dir: &Path) -> Result<()> {
    for name in ["gateway-chat.log.1", "gateway-chat.log"] {
        let Ok(file) = fs::File::open(dir.join(name)) else {
            continue;
        };
        let tx = db.unchecked_transaction()?;
        for l in BufReader::new(file).lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&l) else {
                continue;
            };
            let Some(at) = v["end_unix_ms"].as_i64() else {
                continue;
            };
            let mut record = json!({"reason":label(val(&v,"reason"))});
            for k in [
                "end_unix_ms",
                "status",
                "headers_ms",
                "first_ms",
                "last_ms",
                "duration_ms",
            ] {
                record[k] = json!(v[k].as_u64())
            }
            insert(
                &tx,
                &format!("l:{at}:{}", record["duration_ms"]),
                at,
                &Sample {
                    source: "legacy".into(),
                    record,
                    ..Default::default()
                },
            )?;
        }
        tx.commit()?;
    }
    Ok(())
}
static IMPORT: Mutex<()> = Mutex::new(());
pub(crate) fn action(dir: &Path, action: &str, data: Value) -> Result<Value> {
    if action == "usage_route" {
        return standby::settings(dir, data);
    }
    if action == "usage_budget" && !dir.join("usage.sqlite").exists() {
        return Ok(Value::Null);
    }
    let db = open(dir)?;
    if action == "usage_budget" {
        let configured: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM preferences WHERE k='pricing')",
            [],
            |r| r.get(0),
        )?;
        if !configured {
            return Ok(Value::Null);
        }
    }
    if action == "usage_save" {
        let config = serde_json::to_string(&data["config"])?;
        ensure!(
            config.len() < 65536 && data["config"].is_object(),
            "费用设置无效"
        );
        db.execute(
            "INSERT OR REPLACE INTO preferences VALUES('pricing',?1)",
            [config],
        )?;
        return Ok(json!(true));
    }
    ensure!(
        matches!(action, "usage_snapshot" | "usage_budget"),
        "不支持的操作"
    );
    let _guard = IMPORT.lock().unwrap_or_else(|p| p.into_inner());
    let home = config_path()?.parent().context("无配置目录")?.to_owned();
    let start = data["from"].as_i64().unwrap_or_default().max(0);
    let mut skipped = 0;
    let mut diagnostics_ok = true;
    if data["sync"] == true {
        skipped = history(&db, &home)?;
        previous(&db, dir)?;
        diagnostics_ok = diagnostics(&db, &home, start).is_ok();
    }
    let config: String = db.query_row(
        "SELECT coalesce((SELECT data FROM preferences WHERE k='pricing'),'{}')",
        [],
        |r| r.get(0),
    )?;
    let mut stmt =
        db.prepare("SELECT data FROM samples WHERE at>=?1 ORDER BY at DESC LIMIT 100001")?;
    let mut samples = Vec::new();
    for row in stmt.query_map([start], |r| r.get::<_, String>(0))? {
        samples.push(serde_json::from_str::<Value>(&row?)?)
    }
    let truncated = samples.len() > 100000;
    samples.truncate(100000);
    let mut projects = HashMap::new();
    if let Some(conn) = crate::session_log::database(&home, "state_")
        && let Ok(mut q) = conn.prepare("SELECT id,cwd FROM threads")
        && let Ok(rows) = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
    {
        for (key, cwd) in rows.flatten() {
            let key = id(&key);
            if !key.is_empty() {
                projects.insert(key, project(&cwd));
            }
        }
    }
    Ok(
        json!({"rows":samples,"projects":projects,"truncated":truncated,"skipped":skipped,"diagnostics":diagnostics_ok,"config":serde_json::from_str::<Value>(&config)?}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import_is_incremental_and_private() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let f = temp.path().join("rollout-test.jsonl");
        let db = open(temp.path())?;
        let thread = Uuid::new_v4().to_string();
        let lines = [
            json!({"type":"session_meta","payload":{"id":thread,"cwd":"D:/sensitive/demo","base_instructions":"secret"}}),
            json!({"type":"turn_context","payload":{"turn_id":Uuid::new_v4().to_string(),"model":"example"}}),
            json!({"timestamp":"2027-01-01T00:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":12},"last_token_usage":{"input_tokens":10,"cached_input_tokens":5,"output_tokens":2}}}}),
        ];
        let mut data = lines.iter().map(|v| format!("{v}\n")).collect::<String>();
        fs::write(&f, &data)?;
        import_one(&db, &f, "test")?;
        data.push_str(&format!("{}\n", lines[2]));
        fs::write(&f, data)?;
        import_one(&db, &f, "test")?;
        let (n, d): (i64, String) = db.query_row("SELECT count(*),data FROM samples", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
        assert_eq!(n, 1);
        assert!(!d.contains("secret") && !d.contains("sensitive"));
        let sample: Sample = serde_json::from_str(&d)?;
        assert_eq!(sample.project, "demo");
        assert_eq!(sample.usage.unwrap().cached, Some(5));
        Ok(())
    }
    #[test]
    fn only_metering_fields_survive() {
        let mut s = Sample::default();
        s.response(br#"{"type":"response.completed","response":{"model":"sample","output":"secret","usage":{"input_tokens":11,"input_tokens_details":{"cached_tokens":4},"output_tokens":7,"output_tokens_details":{"reasoning_tokens":2}}}}"#);
        let v = json!(s);
        assert_eq!(v["usage"]["reasoning"], 2);
        assert_eq!(v["usage"]["cached"], 4);
        assert!(!v.to_string().contains("secret"));
    }
}
