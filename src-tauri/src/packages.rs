use crate::*;
use anyhow::{Context, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Write};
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
    if full {
        ensure!(
            path.extension().is_some_and(|x| x == "cskin"),
            "请保存为 .cskin"
        );
        return settings::atomic_write(
            path,
            &serde_json::to_vec(
                &json!({"format":"codexskin1","config":draft.config,"media":STANDARD.encode(&b),"sha256":format!("{:x}",Sha256::digest(&b)),"ext":ext,"style":String::from_utf8(css)?,"license":STANDARD.encode(license),"manifest":STANDARD.encode(manifest)}),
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
    let mut m = json!({"packageVersion":1,"skinApiVersion":1,"themeId":id,"version":"1.0.0","minClientVersion":"1.5.21","platforms":["windows","macos"],"capabilities":["background","tokens","safe-css"],"publisher":{"id":"local","displayName":"PubbleUp"},"license":"Unspecified","provenance":{"aiGenerated":false,"summary":"Local theme export"},"files":entries,"createdAt":time::OffsetDateTime::now_utc().replace_nanosecond(0)?.format(&time::format_description::well_known::Rfc3339)?});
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
pub fn import(dir: &Path, path: &Path) -> anyhow::Result<String> {
    if path.extension().is_none_or(|x| x != "cskin") {
        return Ok(dream_skin_community::import_theme_package(dir, path)?.id);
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
    config.id = fresh();
    Ok(library::save_dream_skin_theme(
        dir,
        &library::DreamSkinThemeDraft {
            config,
            image_path: image.to_string_lossy().into_owned(),
            builtin: false,
        },
    )?
    .id)
}
