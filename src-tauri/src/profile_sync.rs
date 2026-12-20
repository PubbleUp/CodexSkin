use super::*;

// Only the four public profile fields belong to this integration.
const KEYS: [&str; 4] = [
    "chatgptCompatName",
    "chatgptCompatUsername",
    "chatgptCompatEmail",
    "chatgptCompatAvatar",
];
type Fields = [Option<String>; 4];
#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
struct Snapshot {
    path: PathBuf,
    previous: Fields,
    applied: Fields,
}
fn plus_path(app: &AppHandle) -> anyhow::Result<PathBuf> {
    if let Some(dir) = std::env::var_os("CODEX_PLUS_STATE_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Ok(dir.join("settings.json"));
    }
    let home = app.path().home_dir()?;
    if let Ok(pointer) = fs::read_to_string(home.join("settings.path")) {
        let path = PathBuf::from(pointer.trim());
        if path.is_absolute() {
            return Ok(path);
        }
    }
    Ok(home.join(".codex-session-delete/settings.json"))
}

pub fn update(
    app: &AppHandle,
    state: &Store,
    profile: &LocalProfile,
    quit: bool,
) -> anyhow::Result<&'static str> {
    let snapshot = state.dir.join("plus-profile-restore.json");
    let active = !quit
        && profile.enabled
        && profile.sync_plus
        && [
            &profile.name,
            &profile.username,
            &profile.email,
            &profile.avatar,
        ]
        .iter()
        .any(|v| !v.is_empty());
    if !active && !snapshot.exists() {
        return Ok("");
    }
    let path = if state.isolated {
        state.dir.join("mock-plus/settings.json")
    } else {
        plus_path(app)?
    };
    sync_file(&path, &snapshot, active.then_some(profile))
}

fn sync_file(
    path: &Path,
    snapshot: &Path,
    profile: Option<&LocalProfile>,
) -> anyhow::Result<&'static str> {
    ensure!(path.is_file(), "未找到 Codex++ 设置，已保留本地资料");
    ensure!(
        !path.is_symlink() && path.extension().is_some_and(|s| s == "json"),
        "Codex++ 设置路径无效"
    );
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.with_extension("json.lock"))?;
    lock.try_lock().context("Codex++ 正在保存，稍后自动重试")?;
    let mut config: Value = serde_json::from_slice(&fs::read(path)?)?;
    let data = config.as_object_mut().context("Codex++ 设置格式不正确")?;
    ensure!(
        data.contains_key("chatgptCompatEnabled")
            || KEYS.iter().any(|k| data.contains_key(*k))
            || snapshot.exists(),
        "未找到兼容的 Codex++ 资料设置"
    );
    ensure!(
        KEYS.iter()
            .all(|k| data.get(*k).is_none_or(Value::is_string)),
        "资料格式不受支持"
    );
    let current = KEYS.map(|k| data.get(k).and_then(Value::as_str).map(str::to_owned));
    let prior: Option<Snapshot> = if snapshot.exists() {
        Some(serde_json::from_slice(&fs::read(snapshot)?)?)
    } else {
        None
    };
    let mut previous = current.clone();
    if let Some(old) = &prior {
        ensure!(old.path == path, "Codex++ 配置路径已变化，暂停同步");
        for i in 0..KEYS.len() {
            if current[i] == old.applied[i] {
                previous[i] = old.previous[i].clone()
            }
        }
    }
    let target = if let Some(p) = profile {
        let applied =
            [&p.name, &p.username, &p.email, &p.avatar].map(|v| (!v.is_empty()).then(|| v.clone()));
        let next = Snapshot {
            path: path.to_owned(),
            previous,
            applied: applied.clone(),
        };
        if prior.as_ref() != Some(&next) {
            settings::atomic_write(snapshot, &serde_json::to_vec(&next)?)?;
        }
        applied
    } else {
        previous
    };
    if current != target {
        for (key, value) in KEYS.into_iter().zip(target) {
            if let Some(text) = value {
                data.insert(key.into(), Value::String(text));
            } else {
                data.remove(key);
            }
        }
        settings::atomic_write(path, &serde_json::to_vec_pretty(&config)?)?;
    }
    if profile.is_none() {
        if prior.is_some() {
            fs::remove_file(snapshot)?;
        }
        return Ok("已恢复 Codex++ 资料");
    }
    Ok(if config["chatgptCompatEnabled"] == true {
        "资料已同步到 Codex++ 配置，运行中的服务可能需要重启后读取"
    } else {
        "资料已同步到 Codex++ 配置，虚拟账号未启用"
    })
}

#[test]
fn profile_sync_and_release() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("settings.json");
    let snapshot = tmp.path().join("backup.json");
    let initial =
        json!({"chatgptCompatEnabled":false,"chatgptCompatName":"Old","untouched":{"width":1250}});
    fs::write(&path, serde_json::to_vec(&initial)?)?;
    let p = LocalProfile {
        name: "New".into(),
        username: "tag".into(),
        email: "name@example.org".into(),
        avatar: "picture".into(),
        ..Default::default()
    };
    let read = || -> anyhow::Result<Value> { Ok(serde_json::from_slice(&fs::read(&path)?)?) };
    sync_file(&path, &snapshot, Some(&p))?;
    let mut changed = read()?;
    assert_eq!(changed[KEYS[3]], "picture");
    assert_eq!(changed[KEYS[2]], "name@example.org");
    assert_eq!(changed[KEYS[1]], "tag");
    changed[KEYS[0]] = json!("Other");
    fs::write(&path, serde_json::to_vec(&changed)?)?;
    sync_file(&path, &snapshot, Some(&p))?;
    assert_eq!(read()?[KEYS[0]], "New");
    sync_file(&path, &snapshot, None)?;
    let mut expected = initial;
    expected[KEYS[0]] = json!("Other");
    assert_eq!(read()?, expected);
    assert!(!snapshot.exists());
    Ok(())
}
