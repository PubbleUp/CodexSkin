use crate::*;
use anyhow::{Context, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Write};

const SOURCE_ID: &str = "cskinSourceId";

struct PackageIdentity {
    id: String,
    publisher: String,
    version: Option<semver::Version>,
}

fn package_identity(bytes: &[u8]) -> Option<PackageIdentity> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let id = value["themeId"].as_str()?;
    let publisher = value["publisher"]["id"].as_str()?;
    if !library::valid_theme_id(id) || publisher.trim().is_empty() {
        return None;
    }
    Some(PackageIdentity {
        id: id.into(),
        publisher: publisher.into(),
        version: value["version"]
            .as_str()
            .and_then(|v| semver::Version::parse(v).ok()),
    })
}

fn stored_source_id(draft: &library::DreamSkinThemeDraft, manifest: &[u8]) -> String {
    if let Some(id) = draft
        .config
        .extra_fields
        .get(SOURCE_ID)
        .and_then(Value::as_str)
        .filter(|id| library::valid_theme_id(id))
    {
        return id.into();
    }
    if let Some(identity) = package_identity(manifest) {
        // A normal edit also creates editor-defaults.json. The old Copy
        // command instead saved a new baseline with the " 副本" suffix;
        // keep those copies independent even if they were renamed later.
        let defaults = Path::new(&draft.image_path).with_file_name(library::EDITOR_DEFAULTS);
        if draft.config.id != identity.id && defaults.symlink_metadata().is_ok() {
            match library::editor_defaults(draft) {
                Ok(original) if !original.name.ends_with(" 副本") => {}
                _ => return draft.config.id.clone(),
            }
        }
        return identity.id;
    }
    draft.config.id.clone()
}

pub fn mark_independent(config: &mut settings::DreamSkinThemeConfig) {
    config
        .extra_fields
        .insert(SOURCE_ID.into(), json!(config.id));
}

pub fn preserve_source(
    config: &mut settings::DreamSkinThemeConfig,
    original: &library::DreamSkinThemeDraft,
) -> anyhow::Result<()> {
    let manifest = extra(
        Path::new(&original.image_path)
            .parent()
            .context("主题目录缺失")?,
        "manifest.json",
    )?;
    config.extra_fields.insert(
        SOURCE_ID.into(),
        json!(stored_source_id(original, &manifest)),
    );
    Ok(())
}

fn local_id(source_id: &str) -> String {
    // Exported built-ins can be restored as custom themes without replacing
    // the read-only built-in or creating a new copy on every import.
    if builtin(source_id) {
        format!("skin-backup-{source_id}")
    } else {
        source_id.into()
    }
}

#[derive(Debug)]
pub struct ImportedTheme {
    pub id: String,
    pub updated: bool,
    pub(crate) aliases: Vec<String>,
}

impl ImportedTheme {
    pub fn installed(id: String, updated: bool) -> Self {
        Self {
            id,
            updated,
            aliases: Vec::new(),
        }
    }

    pub fn affects_current(&self, prefs: &Prefs, dark: bool) -> bool {
        let current = prefs.current(dark);
        prefs.enabled && (self.id == current || self.aliases.iter().any(|alias| alias == current))
    }

    pub fn remap_prefs(&self, prefs: &Prefs) -> Option<Prefs> {
        let mut next = prefs.clone();
        let mut changed = false;
        for slot in [&mut next.day, &mut next.night, &mut next.selected] {
            if self.aliases.contains(slot) {
                slot.clone_from(&self.id);
                changed = true;
            }
        }
        changed.then_some(next)
    }

    pub fn remove_aliases(&self, dir: &Path) -> anyhow::Result<usize> {
        for alias in &self.aliases {
            library::delete_dream_skin_theme(dir, alias, None)?;
        }
        Ok(self.aliases.len())
    }
}

fn check_version(incoming: &PackageIdentity, current: &PackageIdentity) -> anyhow::Result<()> {
    ensure!(
        incoming.id == current.id && incoming.publisher == current.publisher,
        "同 ID 主题来自不同发布者，已拒绝覆盖"
    );
    if let (Some(new), Some(old)) = (&incoming.version, &current.version) {
        ensure!(
            new >= old,
            "已安装主题版本 {old} 高于导入版本 {new}，已保留新版"
        );
    }
    Ok(())
}

fn plan_import(
    dir: &Path,
    source_id: &str,
    identity: Option<&PackageIdentity>,
) -> anyhow::Result<ImportedTheme> {
    ensure!(library::valid_theme_id(source_id), "主题包 ID 无效");
    let id = local_id(source_id);
    let themes = dir.join("dream-skin/themes");
    let target = themes.join(&id);
    let mut updated = false;
    let mut aliases = Vec::new();
    if target.symlink_metadata().is_ok() {
        let draft = library::load_stored_dream_skin_theme(dir, &id)
            .context("同 ID 本地主题无法确认身份，已拒绝覆盖")?;
        let manifest = extra(&target, "manifest.json")?;
        if let Some(incoming) = identity
            && let Some(current) = package_identity(&manifest)
        {
            if current.id == incoming.id {
                check_version(incoming, &current)?;
            } else {
                // A deliberately copied theme may still carry the original
                // package manifest for attribution. Its own ID is authoritative.
                ensure!(
                    stored_source_id(&draft, &manifest) == source_id
                        && current.publisher == incoming.publisher,
                    "同 ID 本地主题身份不一致，已拒绝覆盖"
                );
            }
        }
        updated = true;
    }
    if let Some(incoming) = identity
        && themes.exists()
    {
        for entry in fs::read_dir(&themes)? {
            let entry = entry?;
            let alias = entry.file_name().to_string_lossy().into_owned();
            // Only the random IDs issued by earlier importers are migration
            // candidates. Never merge by display name or a reused image.
            if alias == id
                || !alias
                    .strip_prefix("skin-")
                    .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                continue;
            }
            let Ok(draft) = library::load_stored_dream_skin_theme(dir, &alias) else {
                continue;
            };
            let Ok(manifest) = extra(&entry.path(), "manifest.json") else {
                continue;
            };
            let Some(current) = package_identity(&manifest) else {
                continue;
            };
            if current.id != incoming.id
                || current.publisher != incoming.publisher
                || stored_source_id(&draft, &manifest) != source_id
            {
                continue;
            }
            check_version(incoming, &current)?;
            library::ensure_known_theme_directory(&entry.path())?;
            aliases.push(alias);
        }
    }
    Ok(ImportedTheme {
        id,
        updated: updated || !aliases.is_empty(),
        aliases,
    })
}

fn extra(dir: &Path, file: &str) -> anyhow::Result<Vec<u8>> {
    let p = dir.join(file);
    if !p.exists() {
        return Ok(vec![]);
    }
    ensure!(
        p.symlink_metadata()?.is_file() && p.metadata()?.len() <= 262144,
        "附件不合法"
    );
    Ok(fs::read(p)?)
}
pub fn export(dir: &Path, id: &str, path: &Path, full: bool) -> anyhow::Result<()> {
    let draft = library::load_stored_dream_skin_theme(dir, id)?;
    let img = Path::new(&draft.image_path);
    let folder = img.parent().unwrap();
    let ext = img.extension().unwrap().to_str().unwrap();
    let mut b = fs::read(img)?;
    let css = extra(folder, "theme.css")?;
    let license = extra(folder, "LICENSE.txt")?;
    let manifest = extra(folder, "manifest.json")?;
    let source_id = stored_source_id(&draft, &manifest);
    if full {
        ensure!(
            path.extension().is_some_and(|x| x == "cskin"),
            "请保存为 .cskin"
        );
        return settings::atomic_write(
            path,
            &serde_json::to_vec(
                &json!({"format":"codexskin1","sourceId":source_id,"config":draft.config,"media":STANDARD.encode(&b),"sha256":format!("{:x}",Sha256::digest(&b)),"ext":ext,"style":String::from_utf8(css)?,"license":STANDARD.encode(license),"manifest":STANDARD.encode(manifest)}),
            )?,
        );
    }
    ensure!(
        path.extension().is_some_and(|x| x == "zip"),
        "请保存为 .zip"
    );
    ensure!(dream_skin::video_mime(ext).is_none(), "视频需导出完整备份");
    let ext = match ext {
        "png" | "webp" | "jpg" => ext,
        "jpeg" => "jpg",
        _ => {
            let mut out = Cursor::new(Vec::new());
            image::load_from_memory(&b)?.write_to(&mut out, image::ImageFormat::Png)?;
            b = out.into_inner();
            "png"
        }
    };
    let filename = format!("background.{ext}");
    let mut theme = serde_json::to_value(draft.config)?;
    let export_id = local_id(&source_id);
    theme.as_object_mut().unwrap().retain(|k, _| {
        [
            "schemaVersion",
            "id",
            "name",
            "brandSubtitle",
            "tagline",
            "projectPrefix",
            "projectLabel",
            "statusText",
            "quote",
            "appearance",
            "art",
            "colors",
        ]
        .contains(&k.as_str())
    });
    theme["id"] = json!(export_id);
    theme["image"] = json!(filename);
    let mut files = vec![
        (
            "theme.json",
            "application/json",
            serde_json::to_vec(&theme)?,
        ),
        (
            "theme.css",
            "text/css",
            if css.is_empty() {
                b"[data-ds-part=\"composer\"] { border-radius: 12px; }".to_vec()
            } else {
                css
            },
        ),
        (
            &filename,
            if ext == "jpg" {
                "image/jpeg"
            } else if ext == "png" {
                "image/png"
            } else {
                "image/webp"
            },
            b,
        ),
    ];
    if !license.is_empty() {
        files.push(("LICENSE.txt", "text/plain", license))
    }
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let mut entries = vec![];
    for (name, mime, bytes) in files {
        zip.start_file(name, options)?;
        zip.write_all(&bytes)?;
        entries.push(json!({"path":name,"mediaType":mime,"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes))}));
    }
    let old = serde_json::from_slice::<Value>(&manifest).unwrap_or_default();
    let mut m = json!({"packageVersion":1,"skinApiVersion":1,"themeId":export_id,"version":"1.0.0","minClientVersion":"1.5.21","platforms":["windows","macos"],"capabilities":["background","tokens","safe-css"],"publisher":{"id":"local","displayName":"PubbleUp"},"license":"Unspecified","provenance":{"aiGenerated":false,"summary":"Local theme export"},"files":entries,"createdAt":time::OffsetDateTime::now_utc().replace_nanosecond(0)?.format(&time::format_description::well_known::Rfc3339)?});
    for key in ["license", "publisher", "provenance", "version"] {
        if !old[key].is_null() {
            m[key] = old[key].clone();
        }
    }
    zip.start_file("manifest.json", options)?;
    zip.write_all(&serde_json::to_vec(&m)?)?;
    let bytes = zip.finish()?.into_inner();
    dream_skin_package::validate_and_read_package(&bytes, "windows")?;
    settings::atomic_write(path, &bytes)
}
pub fn import_validated(
    dir: &Path,
    package: &dream_skin_package::ValidatedDreamSkinPackage,
) -> anyhow::Result<ImportedTheme> {
    let identity = package_identity(&package.manifest_bytes).context("主题包身份无效")?;
    let result = plan_import(dir, &identity.id, Some(&identity))?;
    library::save_validated_dream_skin_package(dir, package)?;
    Ok(result)
}

pub fn import(dir: &Path, path: &Path) -> anyhow::Result<ImportedTheme> {
    if path.extension().is_none_or(|x| x != "cskin") {
        let package = dream_skin_community::read_theme_package(path)?;
        return import_validated(dir, &package);
    }
    ensure!(
        path.symlink_metadata()?.is_file() && path.metadata()?.len() <= 32 * 1024 * 1024,
        "无效的备份大小"
    );
    let v: Value = serde_json::from_slice(&fs::read(path)?)?;
    ensure!(v["format"] == "codexskin1", "格式版本不支持");
    let field = |k: &str| v[k].as_str().context("备份字段缺失");
    let ext = field("ext")?;
    ensure!(
        ext.bytes().all(|c| c.is_ascii_alphanumeric()) && ext.len() <= 4,
        "无效媒体类型"
    );
    let data = STANDARD.decode(field("media")?)?;
    ensure!(
        format!("{:x}", Sha256::digest(&data)) == field("sha256")?,
        "媒体校验失败"
    );
    let tmp = tempfile::tempdir_in(dir)?;
    let folder = tmp.path().join("dream-skin/themes/import");
    fs::create_dir_all(&folder)?;
    let image = folder.join(format!("image.{ext}"));
    fs::write(&image, data)?;
    fs::write(folder.join("theme.json"), "{}")?;
    for (key, file) in [
        ("license", "LICENSE.txt"),
        ("manifest", "manifest.json"),
        ("style", "theme.css"),
    ] {
        let s = field(key)?;
        if !s.is_empty() {
            fs::write(
                folder.join(file),
                if key == "style" {
                    s.as_bytes().to_vec()
                } else {
                    STANDARD.decode(s)?
                },
            )?;
        }
    }
    let mut config: settings::DreamSkinThemeConfig = serde_json::from_value(v["config"].clone())?;
    let manifest = extra(&folder, "manifest.json")?;
    let identity = package_identity(&manifest);
    ensure!(
        v["config"]["id"].as_str().is_some() || identity.is_some(),
        "备份缺少主题 ID"
    );
    let source_id = if let Some(id) = v["sourceId"].as_str() {
        ensure!(
            id == config.id
                || local_id(id) == config.id
                || identity.as_ref().is_some_and(|m| m.id == id),
            "备份主题身份不一致"
        );
        id.to_string()
    } else {
        identity
            .as_ref()
            .map(|m| m.id.clone())
            .unwrap_or_else(|| config.id.clone())
    };
    let result = plan_import(
        dir,
        &source_id,
        identity.as_ref().filter(|m| m.id == source_id),
    )?;
    config.id.clone_from(&result.id);
    config
        .extra_fields
        .insert(SOURCE_ID.into(), json!(source_id));
    library::save_dream_skin_theme(
        dir,
        &library::DreamSkinThemeDraft {
            config,
            image_path: image.to_string_lossy().into_owned(),
            builtin: false,
        },
    )?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_version(dir: &Path, id: &str, version: &str) -> anyhow::Result<()> {
        let path = dir.join("dream-skin/themes").join(id).join("manifest.json");
        let mut manifest: Value = serde_json::from_slice(&fs::read(&path)?)?;
        manifest["version"] = json!(version);
        settings::atomic_write(&path, &serde_json::to_vec(&manifest)?)
    }

    #[test]
    fn importing_a_new_release_merges_legacy_imports_without_touching_copies() -> anyhow::Result<()>
    {
        let source = tempfile::tempdir()?;
        let target = tempfile::tempdir()?;
        seed(source.path())?;
        seed(target.path())?;
        let id = "pub-release";
        let mut theme = library::load_stored_dream_skin_theme(source.path(), "mist-day")?;
        theme.config.id = id.into();
        theme.config.name = "测试主题".into();
        library::save_dream_skin_theme(source.path(), &theme)?;
        let zip = source.path().join("release.zip");
        export(source.path(), id, &zip, false)?;
        import(source.path(), &zip)?;
        set_version(source.path(), id, "1.3.0")?;
        let theme = library::load_stored_dream_skin_theme(source.path(), id)?;

        let mut older = theme.clone();
        older.config.id = fresh();
        let first = library::save_dream_skin_theme(target.path(), &older)?.id;
        set_version(target.path(), &first, "1.1.0")?;
        older.config.id = fresh();
        let second = library::save_dream_skin_theme(target.path(), &older)?.id;
        set_version(target.path(), &second, "1.2.0")?;

        // The user edited a previously imported release, producing a
        // defaults snapshot, and has since installed the canonical release.
        let mut edited = library::load_stored_dream_skin_theme(target.path(), &second)?;
        let defaults = library::editor_defaults(&edited)?;
        edited.config.extra_fields.insert("areas".into(), json!({"sidebarBg":"#102030"}));
        edited.config.extra_fields.insert("transparency".into(), json!({"panel":42}));
        library::save_with_defaults(target.path(), &edited, Some(&defaults))?;
        let mut saved = edited.config.clone();
        preserve_source(&mut saved, &edited)?;
        assert_eq!(saved.extra_fields[SOURCE_ID], id);
        library::save_dream_skin_theme(target.path(), &theme)?;

        // An explicit copy retains the original manifest for attribution,
        // but has its own theme identity and must never be merged.
        let mut independent = theme.clone();
        independent.config.id = fresh();
        mark_independent(&mut independent.config);
        let copy = library::save_dream_skin_theme(target.path(), &independent)?.id;
        let mut legacy_copy = theme.clone();
        legacy_copy.config.id = fresh();
        // The legacy Copy button added a suffix and saved that name in its
        // defaults. Even after renaming, the copy must remain independent.
        let mut copy_defaults = legacy_copy.config.clone();
        copy_defaults.name.push_str(" 副本");
        let legacy_copy =
            library::save_with_defaults(target.path(), &legacy_copy, Some(&copy_defaults))?.id;
        let mut unrelated = library::load_stored_dream_skin_theme(target.path(), "mist-day")?;
        unrelated.config.name.clone_from(&theme.config.name);
        unrelated.config.id = fresh();
        let same_name = library::save_dream_skin_theme(target.path(), &unrelated)?.id;

        // The old backup format carried the manifest but no explicit source ID.
        let backup = source.path().join("release.cskin");
        export(source.path(), id, &backup, true)?;
        let mut previous_format: Value = serde_json::from_slice(&fs::read(&backup)?)?;
        previous_format.as_object_mut().unwrap().remove("sourceId");
        previous_format["config"]["id"] = json!(fresh());
        settings::atomic_write(&backup, &serde_json::to_vec(&previous_format)?)?;
        let imported = import(target.path(), &backup)?;
        assert_eq!(imported.id, id);
        assert!(imported.updated);

        let prefs = Prefs {
            enabled: true,
            day: first.clone(),
            selected: id.into(),
            night: second.clone(),
            ..Prefs::default()
        };
        assert!(imported.affects_current(&prefs, false));
        assert!(imported.affects_current(&prefs, true));
        assert!(imported.affects_current(&Prefs { follow: false, selected: second.clone(), ..prefs.clone() }, true));
        assert!(!imported.affects_current(&Prefs { night: copy.clone(), ..prefs.clone() }, true));
        let prefs = imported.remap_prefs(&prefs).unwrap();
        assert_eq!(prefs.day, id);
        assert_eq!(prefs.selected, id);
        assert_eq!(prefs.night, id);
        assert!(prefs.follow && prefs.enabled);
        assert_eq!(imported.remove_aliases(target.path())?, 2);
        assert!(library::load_stored_dream_skin_theme(target.path(), &first).is_err());
        assert!(library::load_stored_dream_skin_theme(target.path(), &second).is_err());
        assert!(library::load_stored_dream_skin_theme(target.path(), &copy).is_ok());
        assert!(library::load_stored_dream_skin_theme(target.path(), &legacy_copy).is_ok());
        assert!(library::load_stored_dream_skin_theme(target.path(), &same_name).is_ok());
        let imported = import(target.path(), &backup)?;
        assert!(imported.updated);
        assert_eq!(imported.remove_aliases(target.path())?, 0);

        // ZIP imports use the same stable ID as complete backups.
        set_version(source.path(), id, "1.4.0")?;
        export(source.path(), id, &zip, false)?;
        let imported = import(target.path(), &zip)?;
        assert_eq!(imported.id, id);
        assert!(imported.updated);
        assert!(
            import(target.path(), &backup)
                .unwrap_err()
                .to_string()
                .contains("1.4.0")
        );

        let copy_backup = source.path().join("copy.cskin");
        export(target.path(), &copy, &copy_backup, true)?;
        let imported = import(target.path(), &copy_backup)?;
        assert_eq!(imported.id, copy);
        assert!(imported.updated);
        assert_eq!(imported.remove_aliases(target.path())?, 0);
        let copy_zip = source.path().join("copy.zip");
        export(target.path(), &copy, &copy_zip, false)?;
        let imported = import(target.path(), &copy_zip)?;
        assert_eq!(imported.id, copy);
        assert!(imported.updated);
        Ok(())
    }

    #[test]
    fn updating_selected_theme_preserves_selection_and_replaces_config() -> anyhow::Result<()> {
        let source = tempfile::tempdir()?;
        let target = tempfile::tempdir()?;
        seed(source.path())?;
        seed(target.path())?;
        let mut theme = library::load_stored_dream_skin_theme(source.path(), "mist-day")?;
        let id = fresh();
        theme.config.id.clone_from(&id);
        theme.config.name = "旧版".into();
        library::save_dream_skin_theme(source.path(), &theme)?;
        let backup = source.path().join("theme.cskin");
        export(source.path(), &id, &backup, true)?;
        let first = import(target.path(), &backup)?;
        let mut prefs = Prefs { enabled: true, follow: false, ..Prefs::default() };
        assert!(!first.affects_current(&prefs, false));
        prefs.selected.clone_from(&id);

        theme.config.name = "新版".into();
        library::save_dream_skin_theme(source.path(), &theme)?;
        export(source.path(), &id, &backup, true)?;
        let updated = import(target.path(), &backup)?;
        assert!(updated.updated && updated.affects_current(&prefs, true));
        assert_eq!(updated.id, prefs.selected);
        assert!(updated.remap_prefs(&prefs).is_none());
        assert_eq!(library::load_stored_dream_skin_theme(target.path(), &id)?.config.name, "新版");
        assert_eq!(updated.remove_aliases(target.path())?, 0);
        prefs.enabled = false;
        assert!(!updated.affects_current(&prefs, false));
        Ok(())
    }
}
