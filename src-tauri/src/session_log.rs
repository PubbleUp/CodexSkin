use crate::{Prefs, codex_config, connection::eval};
use rusqlite::{Connection, OpenFlags};
use serde_json::json;
use std::{fs, path::Path, time::Duration};

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Style {
    Friendly,
    Playful,
    #[default]
    #[serde(other)]
    Formal,
}

pub(crate) fn database(home: &Path, prefix: &str) -> Option<Connection> {
    let (_, file) = fs::read_dir(home)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name
                .to_str()?
                .strip_prefix(prefix)?
                .strip_suffix(".sqlite")?
                .parse::<u32>()
                .ok()?;
            entry
                .file_type()
                .ok()?
                .is_file()
                .then(|| (version, entry.path()))
        })
        .max_by_key(|(version, _)| *version)?;
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.busy_timeout(Duration::from_millis(50)).ok()?;
    Some(db)
}

fn model_in(home: &Path, thread: &str) -> Option<String> {
    uuid::Uuid::parse_str(thread).ok()?;
    let db = database(home, "state_")?;
    let model: String = db
        .query_row("SELECT model FROM threads WHERE id = ?1", [thread], |r| {
            r.get(0)
        })
        .ok()?;
    (!model.is_empty()
        && model.len() <= 160
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:/@+-".contains(&b)))
    .then_some(model)
}

// Read only status codes for this local request phase. Never send log lines to the window.
fn http_failures(home: &Path, thread: &str, turn: &str, since: i64) -> Option<(u32, u16)> {
    uuid::Uuid::parse_str(thread).ok()?;
    uuid::Uuid::parse_str(turn).ok()?;
    let db = database(home, "logs_")?;
    let mut query = db
        .prepare(
            "SELECT substr(feedback_log_body, instr(feedback_log_body, ' status=') + 8, 3)
         FROM logs
         WHERE thread_id = ?1 AND ts >= ?3 / 1000 AND ts * 1000 + ts_nanos / 1000000 >= ?3
           AND target = 'codex_http_client::client'
           AND instr(feedback_log_body, 'turn_id=' || ?2 || ' ') > 0
           AND instr(feedback_log_body, 'api.path=\"/responses\"') > 0
           AND instr(feedback_log_body, 'Request completed method=POST ') > 0
           AND instr(feedback_log_body, ' status=') > 0
         ORDER BY ts DESC, ts_nanos DESC, id DESC LIMIT 64",
        )
        .ok()?;
    let mut rows = query.query(rusqlite::params![thread, turn, since]).ok()?;
    let mut failures = 0;
    let mut latest = 0;
    while let Some(row) = rows.next().ok()? {
        let code = row.get::<_, String>(0).ok()?.parse::<u16>().ok()?;
        if !(400..600).contains(&code) {
            break;
        }
        if failures == 0 {
            latest = code;
        }
        failures += 1;
    }
    Some((failures, latest))
}

pub(crate) async fn sync(
    endpoint: &str,
    pref: &Prefs,
    instance: &str,
    isolated: bool,
) -> anyhow::Result<()> {
    let owner = json!(instance);
    let style = json!(pref.session_log_style);
    let check = format!(
        "window.__cskinSessionLog?.owner === {owner} && window.__cskinSessionLog.beat({style})"
    );
    let mut result = eval(endpoint, &check).await?;
    if result == false {
        let install = format!(
            "({})({owner},{style},({}),{}, {})",
            include_str!("../../runtime/session-log.js")
                .trim()
                .trim_end_matches(';'),
            include_str!("../../runtime/session-monitor.js")
                .trim()
                .trim_end_matches(';'),
            include_str!("../../runtime/log-labels.json"),
            json!(include_str!("../../runtime/session-log.css"))
        );
        result = eval(endpoint, &install).await?;
    }
    if !isolated
        && let Some(thread) = result["thread"].as_str()
        && let Some(turn) = result["turn"].as_str().filter(|s| s.len() <= 120)
    {
        let id = thread.to_owned();
        let turn_id = turn.to_owned();
        let need_model = result["model"] == true;
        let since = result["since"].as_i64().filter(|ms| *ms > 0);
        let (model, failures) = tokio::task::spawn_blocking(move || {
            let config = codex_config::config_path().ok()?;
            let home = config.parent()?;
            Some((
                need_model.then(|| model_in(home, &id)).flatten(),
                since.and_then(|ms| http_failures(home, &id, &turn_id, ms)),
            ))
        })
        .await?
        .unwrap_or_default();
        if model.is_some() || failures.is_some_and(|(n, _)| n > 0 || result["warned"] == true) {
            eval(
                endpoint,
                &format!(
                    "window.__cskinSessionLog?.fill({},{},{},{},{})",
                    json!(thread),
                    json!(turn),
                    json!(model),
                    json!(since),
                    json!(failures)
                ),
            )
            .await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_errors_are_scoped_to_thread_turn_and_wait_start() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let id = uuid::Uuid::new_v4().to_string();
        let turn = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        assert_eq!(http_failures(home, &id, &turn, 10100), None);
        let db = Connection::open(home.join("logs_2.sqlite")).unwrap();
        db.execute("CREATE TABLE logs(id INTEGER PRIMARY KEY, thread_id TEXT, ts INTEGER, ts_nanos INTEGER, target TEXT, feedback_log_body TEXT)", []).unwrap();
        let add = |thread: &str, turn: &str, ms: i64, path: &str, code: u16| {
            let line = format!(
                "turn_id={turn} model=x api.path=\"{path}\": Request completed method=POST url=private status={code} text"
            );
            db.execute(
                "INSERT INTO logs VALUES(NULL,?1,10,?2,'codex_http_client::client',?3)",
                rusqlite::params![thread, ms * 1_000_000, line],
            )
            .unwrap();
        };
        add(&id, &turn, 99, "/responses", 500);
        add(&id, &turn, 100, "/responses", 504);
        add(&id, &turn, 110, "/responses", 502);
        add(&id, &other, 120, "/responses", 503);
        add(&other, &turn, 130, "/responses", 503);
        add(&id, &turn, 140, "/images", 503);
        assert_eq!(http_failures(home, &id, &turn, 10100), Some((2, 502)));
        add(&id, &turn, 150, "/responses", 200);
        assert_eq!(http_failures(home, &id, &turn, 10100), Some((0, 0)));
    }

    #[test]
    fn settings_are_backward_compatible() {
        let mut prefs: Prefs = serde_json::from_str("{}").unwrap();
        assert!(!prefs.session_log);
        assert_eq!(prefs.session_log_style, Style::Formal);
        prefs.session_log = true;
        prefs.session_log_style = Style::Playful;
        let restored: Prefs = serde_json::from_value(json!(prefs)).unwrap();
        assert!(restored.session_log);
        assert_eq!(restored.session_log_style, Style::Playful);
        assert_eq!(json!(Style::Formal), "formal");
    }

    #[test]
    fn reads_only_matching_model_from_highest_numbered_database() {
        let dir = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        assert_eq!(model_in(dir.path(), &id), None);
        for n in [10, 9] {
            let db = Connection::open(dir.path().join(format!("state_{n}.sqlite"))).unwrap();
            db.execute("CREATE TABLE threads(id TEXT, model TEXT)", [])
                .unwrap();
            db.execute(
                "INSERT INTO threads VALUES(?1, ?2)",
                [&id, &format!("model-{n}")],
            )
            .unwrap();
        }
        assert_eq!(model_in(dir.path(), &id).as_deref(), Some("model-10"));
        assert_eq!(
            model_in(dir.path(), &uuid::Uuid::new_v4().to_string()),
            None
        );
    }
}
