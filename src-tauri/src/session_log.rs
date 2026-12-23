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

fn model_in(home: &Path, thread: &str) -> Option<String> {
    uuid::Uuid::parse_str(thread).ok()?;
    let (_, file) = fs::read_dir(home)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name
                .to_str()?
                .strip_prefix("state_")?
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
    // Only fill a missing model for the same local thread and turn, never a later turn.
    if !isolated
        && let Some(thread) = result["thread"].as_str()
        && let Some(turn) = result["turn"].as_str().filter(|s| s.len() <= 120)
    {
        let id = thread.to_owned();
        let model = tokio::task::spawn_blocking(move || {
            model_in(codex_config::config_path().ok()?.parent()?, &id)
        })
        .await?;
        if let Some(model) = model {
            eval(
                endpoint,
                &format!(
                    "window.__cskinSessionLog?.fill({},{},{})",
                    json!(thread),
                    json!(turn),
                    json!(model)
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
