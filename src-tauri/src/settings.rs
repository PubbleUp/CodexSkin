// Adapted for Codex Skin from CodexPlusPlus (AGPL-3.0-only), 2026 PubbleUp.
use serde_json::{Map, Value};
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamSkinColors {
    pub background: String,
    pub panel: String,
    pub panel_alt: String,
    pub accent: String,
    pub accent_alt: String,
    pub secondary: String,
    pub highlight: String,
    pub text: String,
    pub muted: String,
    pub line: String,
}

impl Default for DreamSkinColors {
    fn default() -> Self {
        Self {
            background: "#F7F4F5".to_string(),
            panel: "#FFFFFF".to_string(),
            panel_alt: "#FFF7F8".to_string(),
            accent: "#E25563".to_string(),
            accent_alt: "#F07A86".to_string(),
            secondary: "#F3A8AF".to_string(),
            highlight: "#C93D4C".to_string(),
            text: "#2B2224".to_string(),
            muted: "#8A7A7D".to_string(),
            line: "rgba(196, 120, 128, .22)".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamSkinThemeConfig {
    #[serde(default = "default_dream_skin_schema_version")]
    pub schema_version: u8,
    #[serde(default = "default_dream_skin_id")]
    pub id: String,
    #[serde(default = "default_dream_skin_name")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub style_preset: String,
    #[serde(default = "default_dream_skin_brand_subtitle")]
    pub brand_subtitle: String,
    #[serde(default = "default_dream_skin_tagline")]
    pub tagline: String,
    #[serde(default = "default_dream_skin_project_prefix")]
    pub project_prefix: String,
    #[serde(default = "default_dream_skin_project_label")]
    pub project_label: String,
    #[serde(default = "default_dream_skin_status_text")]
    pub status_text: String,
    #[serde(default = "default_dream_skin_quote")]
    pub quote: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<DreamSkinColors>,
    #[serde(flatten)]
    pub extra_fields: Map<String, Value>,
}

fn default_dream_skin_schema_version() -> u8 {
    1
}

fn default_dream_skin_brand_subtitle() -> String {
    "CODEX DREAM SKIN".to_string()
}

fn default_dream_skin_project_prefix() -> String {
    "选择项目 · ".to_string()
}

fn default_dream_skin_project_label() -> String {
    "◉  选择项目".to_string()
}

fn default_dream_skin_id() -> String {
    "mist-day".into()
}
fn default_dream_skin_name() -> String {
    "雾色青山".into()
}
fn default_dream_skin_tagline() -> String {
    "让灵感自然发生".into()
}
fn default_dream_skin_status_text() -> String {
    "CODEX SKIN".into()
}
fn default_dream_skin_quote() -> String {
    String::new()
}
impl Default for DreamSkinThemeConfig {
    fn default() -> Self {
        serde_json::from_str("{}").unwrap()
    }
}
pub fn atomic_write(path: &std::path::Path, bytes: &[u8]) -> anyhow::Result<()> {
    use std::io::Write;
    let parent = path.parent().unwrap();
    std::fs::create_dir_all(parent)?;
    let mut f = tempfile::NamedTempFile::new_in(parent)?;
    f.write_all(bytes)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
