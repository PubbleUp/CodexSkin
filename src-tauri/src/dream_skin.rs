use std::io::Read;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
// Adapted for Codex Skin from CodexPlusPlus (AGPL-3.0-only), 2026 PubbleUp.
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
/// Electron 固定外观后，页面的 prefers-color-scheme 不一定反映 Windows 应用模式。
#[cfg(windows)]
pub fn windows_apps_dark() -> Option<bool> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows::core::w;

    let mut value = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
    }
    .ok()
    .ok()?;
    Some(value == 0)
}
pub const DREAM_SKIN_SOURCE_LIMIT: u64 = 50 * 1024 * 1024;
pub const DREAM_SKIN_PREPARED_LIMIT: u64 = 16 * 1024 * 1024;
pub(crate) fn prepare_dream_skin_image_for_directory(
    source: &Path,
    destination_dir: &Path,
    destination_stem: &str,
) -> anyhow::Result<PathBuf> {
    if destination_stem.is_empty()
        || !destination_stem
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        bail!("invalid Dream Skin destination name");
    }
    let metadata = std::fs::symlink_metadata(source)
        .with_context(|| format!("failed to read image metadata {}", source.display()))?;
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
        bail!("Dream Skin image is not a file");
    }
    if metadata.len() == 0 {
        bail!("Dream Skin image is empty");
    }
    if metadata.len() > DREAM_SKIN_SOURCE_LIMIT {
        bail!("Dream Skin source image exceeds 50 MiB");
    }

    let extension = supported_image_extension(source)?;
    std::fs::create_dir_all(destination_dir).with_context(|| {
        format!(
            "failed to create Dream Skin theme directory {}",
            destination_dir.display()
        )
    })?;

    if video_mime(&extension).is_some() {
        let bytes = read_skin_video(source, &extension)?;
        let destination = destination_dir.join(format!("{destination_stem}.{extension}"));
        crate::settings::atomic_write(&destination, &bytes)?;
        return Ok(destination);
    }
    let (prepared_path, prepared_extension) = prepare_image(source, destination_dir, &extension)?;
    let prepared_metadata = std::fs::metadata(&prepared_path).with_context(|| {
        format!(
            "failed to read prepared image metadata {}",
            prepared_path.display()
        )
    })?;
    if prepared_metadata.len() == 0 {
        remove_prepared_copy(source, &prepared_path);
        bail!("prepared Dream Skin image is empty");
    }
    if prepared_metadata.len() > DREAM_SKIN_PREPARED_LIMIT {
        remove_prepared_copy(source, &prepared_path);
        bail!("prepared Dream Skin image exceeds 16 MiB");
    }

    let destination = destination_dir.join(format!("{destination_stem}.{prepared_extension}"));
    let bytes = std::fs::read(&prepared_path)
        .with_context(|| format!("failed to read prepared image {}", prepared_path.display()))?;
    crate::check_image(&bytes)?;
    crate::settings::atomic_write(&destination, &bytes)
        .with_context(|| format!("failed to store Dream Skin image {}", destination.display()))?;
    remove_prepared_copy(source, &prepared_path);
    Ok(destination)
}
fn supported_image_extension(path: &Path) -> anyhow::Result<String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| anyhow::anyhow!("unsupported Dream Skin image format"))?;
    #[cfg(target_os = "macos")]
    let supported = matches!(
        extension.as_str(),
        "png" | "gif" | "bmp" | "jpg" | "jpeg" | "heic" | "tif" | "tiff" | "webp"
    );
    #[cfg(not(target_os = "macos"))]
    let supported = matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
    );
    if !supported && video_mime(&extension).is_none() {
        bail!("unsupported Dream Skin image format: {extension}");
    }
    Ok(extension)
}

pub(crate) fn video_mime(extension: &str) -> Option<&'static str> {
    match extension {
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        _ => None,
    }
}

pub(crate) fn validate_skin_video(bytes: &[u8], extension: &str) -> anyhow::Result<()> {
    let valid = match extension {
        "mp4" if bytes.len() >= 16 => {
            let box_len = u32::from_be_bytes(bytes[..4].try_into()?) as usize;
            (16..=bytes.len()).contains(&box_len)
                && &bytes[4..8] == b"ftyp"
                && std::iter::once(&bytes[8..12])
                    .chain(bytes[16..box_len].chunks_exact(4))
                    .any(|brand| {
                        matches!(
                            brand,
                            b"isom"
                                | b"iso2"
                                | b"iso4"
                                | b"iso5"
                                | b"iso6"
                                | b"mp41"
                                | b"mp42"
                                | b"avc1"
                                | b"dash"
                                | b"M4V "
                        )
                    })
        }
        "webm" => {
            bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
                && bytes[..bytes.len().min(4096)]
                    .windows(7)
                    .any(|field| field == b"\x42\x82\x84webm")
        }
        _ => false,
    };
    if !valid {
        bail!("Dream Skin video is not a supported {extension} container");
    }
    Ok(())
}

pub(crate) fn read_skin_video(path: &Path, extension: &str) -> anyhow::Result<Vec<u8>> {
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.file_type().is_file() || metadata.len() > DREAM_SKIN_PREPARED_LIMIT {
        bail!("Dream Skin video must be a local file of at most 16 MiB");
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(DREAM_SKIN_PREPARED_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > DREAM_SKIN_PREPARED_LIMIT {
        bail!("Dream Skin video exceeds 16 MiB");
    }
    validate_skin_video(&bytes, extension)?;
    Ok(bytes)
}

#[cfg(target_os = "macos")]
fn prepare_image(
    source: &Path,
    managed_dir: &Path,
    extension: &str,
) -> anyhow::Result<(PathBuf, String)> {
    if extension == "gif" {
        return Ok((source.to_path_buf(), extension.to_string()));
    }
    let prepared = managed_dir.join(".dream-skin-import.jpg");
    let output = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "jpeg"])
        .arg(source)
        .arg("--out")
        .arg(&prepared)
        .output()
        .context("failed to run macOS image converter")?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        bail!("macOS could not convert the Dream Skin image: {message}");
    }
    Ok((prepared, "jpg".to_string()))
}

#[cfg(not(target_os = "macos"))]
fn prepare_image(
    source: &Path,
    _managed_dir: &Path,
    extension: &str,
) -> anyhow::Result<(PathBuf, String)> {
    Ok((source.to_path_buf(), extension.to_string()))
}

fn remove_prepared_copy(source: &Path, prepared: &Path) {
    if prepared != source {
        let _ = std::fs::remove_file(prepared);
    }
}
