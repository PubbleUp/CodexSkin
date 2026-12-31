//! SQLite is the only live settings store. The original files stay in place for rollback.
use crate::{Prefs, dream_skin_market, image_gateway};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::{Serialize, de::DeserializeOwned};
use std::{collections::BTreeMap, fs, path::Path, time::Duration};

const FILE: &str = "codex-skin.db";
const VERSION: i64 = 1;

fn connect(dir: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(dir.join(FILE), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(4))?;
    Ok(db)
}

pub fn open(dir: &Path) -> Result<Connection> {
    let db = connect(dir)?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(version == VERSION, "不支持的设置数据库版本 {version}");
    Ok(db)
}

pub fn initialize(dir: &Path, isolated: bool) -> Result<()> {
    initialize_with(dir, |service, id| {
        if isolated {
            return None;
        }
        keyring::Entry::new(service, id).ok()?.get_password().ok()
    })
}

pub(crate) fn initialize_with(
    dir: &Path,
    read_legacy: impl FnMut(&str, &str) -> Option<String>,
) -> Result<()> {
    let path = dir.join(FILE);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Err(e) = options.open(&path)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(e.into());
    }
    let mut db = connect(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version == VERSION {
        return Ok(());
    }
    ensure!(
        version == 0,
        "不支持的设置数据库版本 {version}，请更新 Codex Skin"
    );
    tx.execute_batch(
        "
        CREATE TABLE settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE services(name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE theme_installs(id TEXT PRIMARY KEY, version TEXT NOT NULL);
        CREATE TABLE credentials(id TEXT PRIMARY KEY, sealed BLOB NOT NULL);
    ",
    )?;
    let prefs: Prefs = legacy(dir, "settings.json")?.unwrap_or_default();
    put_prefs(&tx, &prefs)?;
    for (id, version) in dream_skin_market::legacy_installs(dir)? {
        record_install(&tx, &id, &version)?;
    }
    image_gateway::migrate(dir, &tx, read_legacy)?;
    tx.pragma_update(None, "user_version", VERSION)?;
    tx.commit()?;
    Ok(())
}

pub fn legacy<T: DeserializeOwned>(dir: &Path, name: &str) -> Result<Option<T>> {
    let file = dir.join(name);
    if !file.try_exists()? {
        return Ok(None);
    }
    let data = fs::read(&file)?;
    Ok(Some(serde_json::from_slice(&data).with_context(|| {
        format!("无法迁移 {name}，原文件已保留")
    })?))
}

pub fn prefs(dir: &Path) -> Result<Prefs> {
    let value: String =
        open(dir)?.query_row("SELECT value FROM settings WHERE name='prefs'", [], |r| {
            r.get(0)
        })?;
    Ok(serde_json::from_str(&value)?)
}

fn put_prefs(db: &Connection, prefs: &Prefs) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO settings(name,value) VALUES('prefs',?1)",
        [serde_json::to_string(prefs)?],
    )?;
    Ok(())
}

pub fn save_prefs(dir: &Path, prefs: &Prefs) -> Result<()> {
    put_prefs(&open(dir)?, prefs)
}

// Ordering is library metadata. Changing it must not reapply the active skin.
pub fn theme_order(dir: &Path) -> Result<Vec<String>> {
    let value: String = open(dir)?.query_row(
        "SELECT COALESCE((SELECT value FROM settings WHERE name='theme_order'), '[]')",
        [],
        |r| r.get(0),
    )?;
    Ok(serde_json::from_str(&value)?)
}

pub fn save_theme_order(dir: &Path, ids: &[String]) -> Result<()> {
    open(dir)?.execute(
        "INSERT OR REPLACE INTO settings(name,value) VALUES('theme_order',?1)",
        [serde_json::to_string(ids)?],
    )?;
    Ok(())
}

pub fn service<T: DeserializeOwned>(db: &Connection, name: &str) -> Result<T> {
    let value: String = db.query_row("SELECT value FROM services WHERE name=?1", [name], |r| {
        r.get(0)
    })?;
    Ok(serde_json::from_str(&value)?)
}

pub fn save_service(db: &Connection, name: &str, value: &impl Serialize) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO services(name,value) VALUES(?1,?2)",
        params![name, serde_json::to_string(value)?],
    )?;
    Ok(())
}

pub fn record_install(db: &Connection, id: &str, version: &str) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO theme_installs(id,version) VALUES(?1,?2)",
        [id, version],
    )?;
    Ok(())
}

pub fn installs(dir: &Path) -> Result<BTreeMap<String, String>> {
    let db = open(dir)?;
    let mut stmt = db.prepare("SELECT id,version FROM theme_installs")?;
    Ok(stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upgrade_is_atomic_and_does_not_replay_stale_json() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let market = dir.join("dream-skin/market");
        fs::create_dir_all(&market)?;
        fs::write(
            market.join("installed.json"),
            r#"{"schemaVersion":1,"themes":{"forest":"v1"}}"#,
        )?;
        let original = r#"{"profile":{"name":"阿明","sync_plus":true},"session_delete":true,"port":7889}"#;
        fs::write(dir.join("settings.json"), original)?;
        fs::write(dir.join("search-service.json"), "{")?;
        assert!(initialize(dir, true).is_err());
        assert!(open(dir).is_err());
        fs::write(
            dir.join("search-service.json"),
            r#"{"enabled":false,"provider":"Exa","mode":"direct","limit":3}"#,
        )?;
        initialize(dir, true)?;
        let mut p = prefs(dir)?;
        assert_eq!(p.profile.name, "阿明");
        assert!(serde_json::to_value(&p.profile)?.get("sync_plus").is_none());
        assert!(p.sidebar_auto && !p.sidebar_collapsed);
        assert!(p.session_delete);
        assert_eq!(p.port, 7889);
        assert_eq!(installs(dir)?["forest"], "v1");
        record_install(&open(dir)?, "forest", "v2")?;
        p.port = 7890;
        p.sidebar_auto = false;
        p.sidebar_collapsed = true;
        save_prefs(dir, &p)?;
        initialize_with(dir, |_, _| panic!("unexpected keychain access"))?;
        assert_eq!(prefs(dir)?.port, 7890);
        let restored = prefs(dir)?;
        assert!(!restored.sidebar_auto && restored.sidebar_collapsed);
        assert_eq!(installs(dir)?["forest"], "v2");
        assert_eq!(fs::read_to_string(dir.join("settings.json"))?, original);
        open(dir)?.pragma_update(None, "user_version", 99)?;
        assert!(initialize(dir, true).is_err());
        assert!(save_prefs(dir, &p).is_err());
        Ok(())
    }
}
