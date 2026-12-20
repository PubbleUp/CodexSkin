// Adapted for Codex Skin from CodexPlusPlus (AGPL-3.0-only), 2026 PubbleUp.
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use serde::{Deserialize, Serialize};

use crate::settings::DreamSkinThemeConfig;

const THEMES_DIR: &str = "dream-skin/themes";
const THEME_CONFIG_FILE: &str = "theme.json";
const THEME_CONFIG_LIMIT: u64 = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DreamSkinThemeKind {
    Builtin,
    Stored,
    ActiveUnsaved,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamSkinThemeSummary {
    pub key: String,
    pub id: String,
    pub name: String,
    pub preview_path: String,
    pub kind: DreamSkinThemeKind,
    pub builtin: bool,
    pub active: bool,
    pub modified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamSkinThemeDraft {
    pub config: DreamSkinThemeConfig,
    pub image_path: String,
    pub builtin: bool,
}

fn find_theme_image(directory: &Path) -> Option<PathBuf> {
    let mut images = std::fs::read_dir(directory)
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            let Ok(metadata) = std::fs::symlink_metadata(path) else {
                return false;
            };
            metadata.file_type().is_file()
                && !metadata.file_type().is_symlink()
                && supported_image_extension(path)
        });
    let image = images.next()?;
    if images.next().is_some() {
        return None;
    }
    Some(image)
}

fn supported_image_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|extension| {
            matches!(
                extension.as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "mp4" | "webm"
            )
        })
}

pub(crate) fn valid_theme_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    (1..=64).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes.iter().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_' | b'.')
        })
}

pub(crate) const EDITOR_DEFAULTS: &str = "editor-defaults.json";

pub fn editor_defaults(theme: &DreamSkinThemeDraft) -> anyhow::Result<DreamSkinThemeConfig> {
    let path = Path::new(&theme.image_path).with_file_name(EDITOR_DEFAULTS);
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // Legacy themes have no snapshot. Keep their palette but clear local area overrides.
            let mut original = theme.config.clone();
            original.extra_fields.remove("areas");
            original.extra_fields.remove("transparency");
            return Ok(original);
        }
        Err(e) => return Err(e.into()),
    };
    if !meta.is_file() || meta.len() > THEME_CONFIG_LIMIT {
        bail!("无效的主题默认设置");
    }
    let config: DreamSkinThemeConfig = serde_json::from_slice(&std::fs::read(path)?)?;
    if config.id != theme.config.id {
        bail!("主题默认设置与当前主题不匹配");
    }
    Ok(config)
}

pub fn save_dream_skin_theme(
    state_dir: &Path,
    draft: &DreamSkinThemeDraft,
) -> anyhow::Result<DreamSkinThemeSummary> {
    save_with_defaults(state_dir, draft, None)
}

pub fn save_with_defaults(
    state_dir: &Path,
    draft: &DreamSkinThemeDraft,
    defaults: Option<&DreamSkinThemeConfig>,
) -> anyhow::Result<DreamSkinThemeSummary> {
    validate_theme_draft(draft)?;
    if crate::builtin(&draft.config.id) {
        bail!("请复制后编辑内置主题")
    }
    let themes_dir = state_dir.join(THEMES_DIR);
    std::fs::create_dir_all(&themes_dir)
        .with_context(|| format!("failed to create {}", themes_dir.display()))?;
    reject_symlink(&themes_dir)?;

    let suffix = unique_suffix();
    let staging = themes_dir.join(format!(".stage-{}-{suffix}", draft.config.id));
    std::fs::create_dir(&staging).with_context(|| {
        format!(
            "failed to create theme staging directory {}",
            staging.display()
        )
    })?;

    let staged = (|| -> anyhow::Result<()> {
        if draft.image_path.trim().is_empty() {
            let (_, bytes) = crate::assets::dream_skin_default_image();
            crate::settings::atomic_write(&staging.join("image.png"), bytes)?;
        } else {
            crate::dream_skin::prepare_dream_skin_image_for_directory(
                Path::new(draft.image_path.trim()),
                &staging,
                "image",
            )?;
        }
        if let Some(folder) = Path::new(&draft.image_path).parent() {
            if folder.join("theme.json").is_file()
                && folder
                    .parent()
                    .is_some_and(|v| v.ends_with("dream-skin/themes"))
            {
                copy_extras(folder, &staging)?;
            }
        }
        if let Some(original) = defaults {
            let mut original = original.clone();
            original.id.clone_from(&draft.config.id);
            let bytes = serde_json::to_vec(&original)?;
            if bytes.len() as u64 > THEME_CONFIG_LIMIT {
                bail!("主题默认设置过大");
            }
            crate::settings::atomic_write(&staging.join(EDITOR_DEFAULTS), &bytes)?;
        }
        let config = serde_json::to_vec_pretty(&draft.config)?;
        if config.len() as u64 > THEME_CONFIG_LIMIT {
            bail!("Dream Skin theme config exceeds 256 KiB");
        }
        crate::settings::atomic_write(&staging.join(THEME_CONFIG_FILE), &config)?;
        Ok(())
    })();
    if let Err(error) = staged {
        let _ = remove_known_theme_directory(&staging);
        return Err(error);
    }

    let target = themes_dir.join(&draft.config.id);
    replace_theme_directory(&staging, &target, &suffix)?;
    let stored = load_stored_dream_skin_theme(state_dir, &draft.config.id)?;
    Ok(summary_from_draft(&stored, false, false))
}

pub fn save_validated_dream_skin_package(
    state_dir: &Path,
    package: &crate::dream_skin_package::ValidatedDreamSkinPackage,
) -> anyhow::Result<DreamSkinThemeSummary> {
    crate::check_image(&package.image_bytes)?;
    let config: DreamSkinThemeConfig = serde_json::from_value(package.theme.clone())
        .context("主题包 theme.json 与 Codex++ 主题配置不兼容")?;
    let draft = DreamSkinThemeDraft {
        config: config.clone(),
        image_path: String::new(),
        builtin: false,
    };
    validate_theme_draft(&draft)?;
    if crate::builtin(&config.id) {
        bail!("保留的主题 ID")
    }

    let themes_dir = state_dir.join(THEMES_DIR);
    std::fs::create_dir_all(&themes_dir)
        .with_context(|| format!("failed to create {}", themes_dir.display()))?;
    reject_symlink(&themes_dir)?;
    let target = themes_dir.join(&config.id);
    if target.exists() {
        let existing = load_stored_dream_skin_theme(state_dir, &config.id)
            .context("同 ID 本地主题无法确认身份，已拒绝覆盖")?;
        if existing.config.id != config.id {
            bail!("同 ID 本地主题身份不一致，已拒绝覆盖");
        }
    }
    let suffix = unique_suffix();
    let staging = themes_dir.join(format!(".stage-{}-{suffix}", config.id));
    std::fs::create_dir(&staging).with_context(|| {
        format!(
            "failed to create Dream Skin package staging directory {}",
            staging.display()
        )
    })?;
    let staged = (|| -> anyhow::Result<()> {
        let image_extension = match package.image_name.as_str() {
            "background.webp" => "webp",
            "background.jpg" => "jpg",
            "background.png" => "png",
            other => bail!("unsupported Dream Skin package image: {other}"),
        };
        crate::settings::atomic_write(
            &staging.join(format!("image.{image_extension}")),
            &package.image_bytes,
        )?;
        crate::settings::atomic_write(
            &staging.join(THEME_CONFIG_FILE),
            &serde_json::to_vec_pretty(&config)?,
        )?;
        crate::settings::atomic_write(&staging.join("theme.css"), package.css.as_bytes())?;
        crate::settings::atomic_write(&staging.join("manifest.json"), &package.manifest_bytes)?;
        if let Some(license) = &package.license_bytes {
            crate::settings::atomic_write(&staging.join("LICENSE.txt"), license)?;
        }
        Ok(())
    })();
    if let Err(error) = staged {
        let _ = remove_known_theme_directory(&staging);
        return Err(error);
    }
    if let Err(error) = replace_theme_directory(&staging, &target, &suffix) {
        let _ = remove_known_theme_directory(&staging);
        return Err(error);
    }
    let stored = load_stored_dream_skin_theme(state_dir, &config.id)?;
    Ok(summary_from_draft(&stored, false, false))
}

pub fn load_stored_dream_skin_theme(
    state_dir: &Path,
    id: &str,
) -> anyhow::Result<DreamSkinThemeDraft> {
    if !valid_theme_id(id) {
        bail!("invalid Dream Skin theme id");
    }
    let directory = state_dir.join(THEMES_DIR).join(id);
    let metadata = std::fs::symlink_metadata(&directory)
        .with_context(|| format!("Dream Skin theme not found: {id}"))?;
    if !metadata.file_type().is_dir() || metadata.file_type().is_symlink() {
        bail!("Dream Skin theme path is not a safe directory");
    }
    let config_path = directory.join(THEME_CONFIG_FILE);
    let metadata = std::fs::symlink_metadata(&config_path)
        .with_context(|| format!("Dream Skin theme config not found: {id}"))?;
    if !metadata.file_type().is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > THEME_CONFIG_LIMIT
    {
        bail!("invalid Dream Skin theme config");
    }
    let config: DreamSkinThemeConfig = serde_json::from_slice(&std::fs::read(&config_path)?)?;
    if config.id != id {
        bail!("Dream Skin theme id does not match directory");
    }
    let image = find_theme_image(&directory)
        .ok_or_else(|| anyhow::anyhow!("Dream Skin theme must contain exactly one image"))?;
    let draft = DreamSkinThemeDraft {
        config,
        image_path: image.to_string_lossy().into_owned(),
        builtin: false,
    };
    validate_theme_draft(&draft)?;
    Ok(draft)
}

pub fn delete_dream_skin_theme(
    state_dir: &Path,
    id: &str,
    active_id: Option<&str>,
) -> anyhow::Result<()> {
    if !valid_theme_id(id) {
        bail!("invalid Dream Skin theme id");
    }
    if active_id.is_some_and(|active| active == id) {
        bail!("current Dream Skin theme cannot be deleted");
    }
    let directory = state_dir.join(THEMES_DIR).join(id);
    let metadata = std::fs::symlink_metadata(&directory)
        .with_context(|| format!("Dream Skin theme not found: {id}"))?;
    if !metadata.file_type().is_dir() || metadata.file_type().is_symlink() {
        bail!("Dream Skin theme path is not a safe directory");
    }
    let stored = load_stored_dream_skin_theme(state_dir, id)?;
    if crate::builtin(&stored.config.id) {
        bail!("built-in Dream Skin theme cannot be deleted");
    }
    remove_known_theme_directory(&directory)
}

fn validate_theme_draft(draft: &DreamSkinThemeDraft) -> anyhow::Result<()> {
    if draft.builtin {
        bail!("built-in Dream Skin theme is read-only");
    }
    if !valid_theme_id(&draft.config.id) {
        bail!("invalid Dream Skin theme id");
    }
    if draft.config.schema_version != 1 {
        bail!("unsupported Dream Skin theme schema");
    }
    if draft.config.name.trim().is_empty() {
        bail!("Dream Skin theme name is empty");
    }
    if !draft.config.style_preset.is_empty() && !valid_theme_id(&draft.config.style_preset) {
        bail!("invalid Dream Skin style preset");
    }
    if let Some(colors) = &draft.config.colors {
        for color in [
            &colors.background,
            &colors.panel,
            &colors.panel_alt,
            &colors.accent,
            &colors.accent_alt,
            &colors.secondary,
            &colors.highlight,
            &colors.text,
            &colors.muted,
            &colors.line,
        ] {
            if !valid_css_color(color) {
                bail!("invalid Dream Skin theme color: {color}");
            }
        }
    }
    Ok(())
}

fn valid_css_color(value: &str) -> bool {
    let value = value.trim();
    if let Some(hex) = value.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8)
            && hex.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    let body = value
        .strip_prefix("rgb(")
        .or_else(|| value.strip_prefix("rgba("))
        .and_then(|value| value.strip_suffix(')'));
    body.is_some_and(|body| {
        !body.is_empty()
            && body.bytes().all(|byte| {
                byte.is_ascii_digit()
                    || byte.is_ascii_whitespace()
                    || matches!(byte, b',' | b'.' | b'%')
            })
    })
}

fn unique_suffix() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{}-{nanos}", std::process::id())
}

fn replace_theme_directory(staging: &Path, target: &Path, suffix: &str) -> anyhow::Result<()> {
    if !target.exists() {
        std::fs::rename(staging, target)
            .with_context(|| format!("failed to install Dream Skin theme {}", target.display()))?;
        return Ok(());
    }
    reject_symlink(target)?;
    ensure_known_theme_directory(target)?;
    let parent = target
        .parent()
        .context("Dream Skin theme target has no parent")?;
    let id = target
        .file_name()
        .and_then(|value| value.to_str())
        .context("Dream Skin theme target has invalid id")?;
    let backup = parent.join(format!(".backup-{id}-{suffix}"));
    std::fs::rename(target, &backup)
        .with_context(|| format!("failed to back up Dream Skin theme {id}"))?;
    if let Err(error) = std::fs::rename(staging, target) {
        let _ = std::fs::rename(&backup, target);
        return Err(error).context("failed to replace Dream Skin theme directory");
    }
    remove_known_theme_directory(&backup)?;
    Ok(())
}

pub(crate) fn ensure_known_theme_directory(directory: &Path) -> anyhow::Result<()> {
    for entry in std::fs::read_dir(directory)? {
        let path = entry?.path();
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        let metadata = std::fs::symlink_metadata(&path)?;
        let known = metadata.file_type().is_file()
            && !metadata.file_type().is_symlink()
            && (name == THEME_CONFIG_FILE
                || name == EDITOR_DEFAULTS
                || name == ".dream-skin-import.jpg"
                || (name.starts_with("image.") && supported_image_extension(&path))
                || matches!(name, "theme.css" | "manifest.json" | "LICENSE.txt"));
        if !known {
            bail!("Dream Skin theme directory contains unknown entry: {name}");
        }
    }
    Ok(())
}

fn remove_known_theme_directory(directory: &Path) -> anyhow::Result<()> {
    if !directory.exists() {
        return Ok(());
    }
    ensure_known_theme_directory(directory)?;
    for entry in std::fs::read_dir(directory)? {
        let path = entry?.path();
        std::fs::remove_file(&path)
            .with_context(|| format!("failed to remove {}", path.display()))?;
    }
    std::fs::remove_dir(directory)
        .with_context(|| format!("failed to remove {}", directory.display()))?;
    Ok(())
}

fn reject_symlink(path: &Path) -> anyhow::Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        bail!("Dream Skin path must not be a symbolic link");
    }
    Ok(())
}

fn summary_from_draft(
    draft: &DreamSkinThemeDraft,
    active: bool,
    modified: bool,
) -> DreamSkinThemeSummary {
    DreamSkinThemeSummary {
        key: format!("stored:{}", draft.config.id),
        id: draft.config.id.clone(),
        name: draft.config.name.clone(),
        preview_path: draft.image_path.clone(),
        kind: DreamSkinThemeKind::Stored,
        builtin: false,
        active,
        modified,
    }
}

pub fn copy_extras(folder: &Path, dest: &Path) -> anyhow::Result<()> {
    for name in ["theme.css", "LICENSE.txt", "manifest.json"] {
        let p = folder.join(name);
        if !p.exists() {
            continue;
        }
        let meta = p.symlink_metadata()?;
        if !meta.is_file() || meta.len() > 262144 {
            bail!("无效的主题附件")
        }
        let b = std::fs::read(p)?;
        if name == "theme.css" {
            crate::dream_skin_package::validate_safe_css(std::str::from_utf8(&b)?)?;
        }
        crate::settings::atomic_write(&dest.join(name), &b)?;
    }
    Ok(())
}
