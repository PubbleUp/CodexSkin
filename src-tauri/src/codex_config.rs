use crate::settings;
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, Item, value};

const ENV_TIME: &str = "include_environment_context_time";

pub fn config_path() -> Result<PathBuf> {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(".codex")))
        .context("无法定位 Codex 配置目录")?;
    ensure!(home.is_absolute(), "CODEX_HOME 应为绝对路径");
    Ok(home.join("config.toml"))
}

pub fn parse(text: &str) -> Result<DocumentMut> {
    text.parse()
        .map_err(|_| anyhow::anyhow!("Codex config.toml 解析失败，请先检查配置"))
}

pub fn commit(path: &Path, before: &str, doc: DocumentMut) -> Result<()> {
    let mut text = doc.to_string();
    if before.contains("\r\n") {
        text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    if text != before {
        ensure!(
            fs::read_to_string(path)? == before,
            "Codex 配置已被其他程序修改，请重试"
        );
        settings::atomic_write(path, text.as_bytes())?;
    }
    Ok(())
}

pub fn omit_environment_time(path: &Path, requested: Option<bool>) -> Result<bool> {
    if !path.try_exists()? {
        if requested == Some(true) {
            let parent = path.parent().context("无法定位 Codex 配置目录")?;
            fs::create_dir_all(parent)?;
            let mut file = tempfile::NamedTempFile::new_in(parent)?;
            writeln!(file, "{ENV_TIME} = false")?;
            file.as_file().sync_all()?;
            file.persist_noclobber(path)?;
        }
        return Ok(requested.unwrap_or(false));
    }

    let path = path.canonicalize()?;
    let before = fs::read_to_string(&path)?;
    let mut doc = parse(&before)?;
    let omitted = match doc.get(ENV_TIME) {
        Some(item) => !item.as_bool().context("环境信息的时间设置必须是布尔值")?,
        None => false,
    };
    let Some(omit) = requested.filter(|&next| next != omitted) else {
        return Ok(omitted);
    };
    if omit {
        let mut item = value(false);
        if let Some(previous) = doc.get(ENV_TIME).and_then(Item::as_value) {
            *item.as_value_mut().unwrap().decor_mut() = previous.decor().clone();
        }
        doc[ENV_TIME] = item;
    } else {
        doc.remove(ENV_TIME);
    }
    commit(&path, &before, doc)?;
    Ok(omit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_preserves_other_context_and_provider_settings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("config.toml");
        let original = "# context\r\ninclude_environment_context = true\r\n[features]\r\nimage_generation = true # keep\r\n[profiles.work]\r\nmodel_provider = 'custom'\r\n";
        fs::write(&path, original)?;
        assert!(!omit_environment_time(&path, None)?);
        omit_environment_time(&path, Some(true))?;
        assert!(omit_environment_time(&path, None)?);
        let doc = parse(&fs::read_to_string(&path)?)?;
        assert_eq!(doc[ENV_TIME].as_bool(), Some(false));
        omit_environment_time(&path, Some(false))?;
        assert_eq!(fs::read_to_string(path)?, original);
        Ok(())
    }

    #[test]
    fn missing_config_is_only_created_on_enable() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join(".codex/config.toml");
        assert!(!omit_environment_time(&path, None)?);
        assert!(!path.exists());
        omit_environment_time(&path, Some(true))?;
        assert!(omit_environment_time(&path, None)?);
        Ok(())
    }

    #[test]
    fn invalid_config_is_never_overwritten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("config.toml");
        for text in ["[broken", "include_environment_context_time = 'false'"] {
            fs::write(&path, text)?;
            assert!(omit_environment_time(&path, Some(true)).is_err());
            assert_eq!(fs::read_to_string(&path)?, text);
        }
        Ok(())
    }
}
