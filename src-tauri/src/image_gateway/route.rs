use super::*;
use crate::codex_config::{commit, parse};
use sha2::{Digest, Sha256};
use std::net::TcpListener;
use toml_edit::{DocumentMut, Item, TableLike, value};

pub(super) const JOURNAL: &str = "image-route.json";
const RESUME: &str = "image-endpoint.json";
const ANIMATION: &str = "image_generation_animation";

// Codex caches the complete endpoint and its local header for the life of
// the process. Retain only the loopback identity, never upstream credentials.
#[derive(Serialize, Deserialize)]
struct Endpoint {
    scope: String,
    port: u16,
    path_id: String,
    actor: Option<String>,
}

impl Endpoint {
    fn read(dir: &Path, scope: &str, actor: bool) -> Option<Self> {
        let saved: Self = serde_json::from_slice(&fs::read(dir.join(RESUME)).ok()?).ok()?;
        if saved.scope != scope || saved.port < 1024 || saved.actor.is_some() != actor {
            return None;
        }
        uuid::Uuid::parse_str(&saved.path_id).ok()?;
        if let Some(token) = &saved.actor {
            uuid::Uuid::parse_str(token).ok()?;
        }
        Some(saved)
    }
}
pub(super) const ACTOR: &str = "x-openai-actor-authorization";

#[derive(Serialize, Deserialize)]
struct LocalAuth {
    token: String,
    created_headers: bool,
    added_auth_flag: bool,
}

fn has_actor(t: &dyn TableLike) -> bool {
    ["http_headers", "env_http_headers"].iter().any(|key| {
        t.get(key)
            .and_then(Item::as_table_like)
            .is_some_and(|headers| {
                headers
                    .iter()
                    .any(|(name, _)| name.eq_ignore_ascii_case(ACTOR))
            })
    })
}

impl LocalAuth {
    // Only the loopback provider uses this credential. Keep the upstream login intact.
    fn install(t: &mut dyn TableLike) -> Result<Option<Self>> {
        if t.get("requires_openai_auth")
            .is_some_and(|v| v.as_bool() != Some(false))
            || has_actor(t)
        {
            return Ok(None);
        }
        let auth = Self {
            token: uuid::Uuid::new_v4().to_string(),
            created_headers: !t.contains_key("http_headers"),
            added_auth_flag: !t.contains_key("requires_openai_auth"),
        };
        if auth.added_auth_flag {
            t.insert("requires_openai_auth", value(false));
        }
        if auth.created_headers {
            t.insert("http_headers", value(toml_edit::InlineTable::new()));
        }
        t.get_mut("http_headers")
            .and_then(Item::as_table_like_mut)
            .context("供应商 http_headers 格式无效")?
            .insert(ACTOR, value(&auth.token));
        Ok(Some(auth))
    }

    fn matches(&self, t: &dyn TableLike) -> bool {
        t.get("http_headers")
            .and_then(|h| h.get(ACTOR))
            .and_then(Item::as_str)
            == Some(&self.token)
    }

    fn restore(&self, t: &mut dyn TableLike) {
        if self.matches(t)
            && let Some(headers) = t.get_mut("http_headers").and_then(Item::as_table_like_mut)
        {
            headers.remove(ACTOR);
            if self.created_headers && headers.is_empty() {
                t.remove("http_headers");
            }
        }
        if self.added_auth_flag
            && t.get("requires_openai_auth").and_then(Item::as_bool) == Some(false)
        {
            t.remove("requires_openai_auth");
        }
    }
}

// Keep just the fields we own. A full config backup would duplicate unrelated credentials.
#[derive(Serialize, Deserialize)]
pub(super) struct Route {
    path: PathBuf,
    provider: String,
    pub original: Option<String>,
    pub local: String,
    created_features: bool,
    added_feature: bool,
    #[serde(default)]
    added_animation: bool,
    #[serde(default)]
    search: bool,
    #[serde(default)]
    search_only: bool,
    #[serde(default)]
    restore_ws: bool,
    #[serde(default)]
    auth: Option<LocalAuth>,
    #[serde(default)]
    selection: Option<Selection>,
    #[serde(default)]
    pub api_login: bool,
}

#[derive(Serialize, Deserialize)]
struct Selection {
    explicit: bool,
    profile: Option<String>,
}

impl Selection {
    fn scope<'a>(&self, doc: &'a mut DocumentMut) -> Option<&'a mut dyn TableLike> {
        match &self.profile {
            Some(id) => doc.get_mut("profiles")?.get_mut(id)?.as_table_like_mut(),
            None => Some(doc.as_table_mut()),
        }
    }

    // A local relay may expose both an OpenAI URL override and a named API provider.
    // Only switch when an exact, unambiguous match already owns the chat credentials.
    fn select(doc: &mut DocumentMut) -> Result<Option<Self>> {
        let Some(original) = doc.get("openai_base_url").and_then(Item::as_str) else {
            return Ok(None);
        };
        let Some(providers) = doc.get("model_providers").and_then(Item::as_table_like) else {
            return Ok(None);
        };
        let mut candidates = providers.iter().filter(|(id, p)| {
            *id != "openai"
                && p.get("base_url").and_then(Item::as_str) == Some(original)
                && p.get("requires_openai_auth")
                    .is_none_or(|v| v.as_bool() == Some(false))
                && p.get("wire_api")
                    .is_none_or(|v| v.as_str() == Some("responses"))
                && [
                    "experimental_bearer_token",
                    "env_key",
                    "auth",
                    "credential_file",
                    "http_headers",
                    "env_http_headers",
                ]
                .iter()
                .any(|key| p.get(key).is_some())
        });
        let Some((id, _)) = candidates.next() else {
            return Ok(None);
        };
        ensure!(
            candidates.next().is_none(),
            "有多个同地址的 API 供应商，请先在 Codex 中选择对话供应商"
        );
        let name = id.to_owned();
        drop(candidates);
        let profile = doc
            .get("profile")
            .and_then(Item::as_str)
            .filter(|id| {
                doc.get("profiles")
                    .and_then(|p| p.get(id))
                    .and_then(|p| p.get("model_provider"))
                    .is_some()
            })
            .map(str::to_owned);
        let mut selected = Self {
            explicit: false,
            profile,
        };
        let scope = selected.scope(doc).context("无法读取当前供应商设置")?;
        selected.explicit = scope.contains_key("model_provider");
        replace(scope, "model_provider", &name);
        Ok(Some(selected))
    }
}

fn table<'a>(doc: &'a mut DocumentMut, provider: &str) -> Result<&'a mut dyn TableLike> {
    if provider == "openai" {
        return Ok(doc.as_table_mut());
    }
    doc.get_mut("model_providers")
        .and_then(|p| p.get_mut(provider))
        .and_then(Item::as_table_like_mut)
        .context("当前 Codex 供应商没有独立配置，无法启用网关")
}

fn url_key(provider: &str) -> &'static str {
    if provider == "openai" {
        "openai_base_url"
    } else {
        "base_url"
    }
}

fn replace(t: &mut dyn TableLike, key: &str, url: &str) {
    let mut item = value(url);
    if let Some(previous) = t.get(key).and_then(Item::as_value) {
        *item.as_value_mut().unwrap().decor_mut() = previous.decor().clone();
    }
    t.insert(key, item);
}

pub(super) enum Repair {
    Current,
    Restored,
    Relay,
    Manual,
}

impl Route {
    pub fn forget(dir: &Path) -> Result<()> {
        let file = dir.join(RESUME);
        if file.try_exists()? {
            fs::remove_file(file)?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn install(dir: &Path, path: &Path, port: u16, api_login: bool) -> Result<Self> {
        Self::prepare(dir, path, api_login, true, false, |_| Ok((port, ()))).map(|(route, _)| route)
    }

    #[cfg(test)]
    pub fn bind(dir: &Path, path: &Path, api_login: bool) -> Result<(Self, TcpListener)> {
        Self::bind_services(dir, path, api_login, true, false)
    }

    pub fn bind_services(
        dir: &Path,
        path: &Path,
        api_login: bool,
        images: bool,
        search: bool,
    ) -> Result<(Self, TcpListener)> {
        Self::prepare(dir, path, api_login, images, search, |preferred| {
            let listener = TcpListener::bind(("127.0.0.1", preferred))
                .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))?;
            listener.set_nonblocking(true)?;
            Ok((listener.local_addr()?.port(), listener))
        })
    }

    fn prepare<T>(
        dir: &Path,
        path: &Path,
        api_login: bool,
        images: bool,
        search: bool,
        bind: impl FnOnce(u16) -> Result<(u16, T)>,
    ) -> Result<(Self, T)> {
        let path = path
            .canonicalize()
            .context("找不到 Codex config.toml，请先运行 Codex 完成配置")?;
        let before = fs::read_to_string(&path)?;
        let mut doc = parse(&before)?;
        let selection = if api_login && active(&doc) == "openai" {
            Selection::select(&mut doc)?
        } else {
            None
        };
        let provider = active(&doc).to_owned();
        let feature = doc.get("features").and_then(|t| t.get("image_generation"));
        ensure!(
            !images || feature.is_none_or(|v| v.as_bool() == Some(true)),
            "Codex 已禁用原生生图，请先启用 features.image_generation"
        );
        let mut route = Self {
            path,
            provider,
            original: None,
            local: String::new(),
            created_features: !doc.contains_key("features"),
            added_feature: images && feature.is_none(),
            added_animation: images && doc.get("features").and_then(|f| f.get(ANIMATION)).is_none(),
            search,
            search_only: !images,
            restore_ws: false,
            auth: None,
            selection,
            api_login,
        };
        if route.added_feature || route.added_animation {
            if route.created_features {
                doc["features"] = toml_edit::table();
            }
            let features = doc["features"]
                .as_table_like_mut()
                .context("features 配置无效")?;
            if route.added_feature {
                features.insert("image_generation", value(true));
            }
            if route.added_animation {
                features.insert(ANIMATION, value(true));
            }
        }
        let t = table(&mut doc, &route.provider)?;
        if search {
            ensure!(
                route.provider != "openai"
                    && t.get("wire_api")
                        .is_none_or(|v| v.as_str() == Some("responses")),
                "联网搜索仅支持自定义 Responses 供应商，请先在 Codex 中选择"
            );
            if t.get("supports_websockets").and_then(Item::as_bool) == Some(true) {
                set_ws(t, false);
                route.restore_ws = true;
            }
        }
        let key = url_key(&route.provider);
        if let Some(item) = t.get(key) {
            let original = item.as_str().context("供应商地址无效")?;
            let url = checked_url(original)?;
            ensure!(
                !url.path().contains("/codex-skin/"),
                "原配置已指向 Codex Skin，请先恢复原供应商地址"
            );
            route.original = Some(original.into());
        } else {
            ensure!(route.provider == "openai", "供应商缺少 base_url");
            ensure!(
                std::env::var_os("OPENAI_BASE_URL").is_none(),
                "检测到 OPENAI_BASE_URL，请先在 Codex 配置中明确原始地址"
            );
        }
        if route.provider != "openai" {
            route.auth = LocalAuth::install(t)?;
        }
        let scope = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(
                &route.path,
                &route.provider,
                &route.original,
                api_login,
            ))?)
        );
        let saved = Endpoint::read(dir, &scope, route.auth.is_some());
        let (port, listener) = bind(saved.as_ref().map_or(0, |s| s.port))?;
        let endpoint = saved
            .filter(|s| s.port == port)
            .unwrap_or_else(|| Endpoint {
                scope,
                port,
                path_id: uuid::Uuid::new_v4().to_string(),
                actor: route.local_token().map(str::to_owned),
            });
        if let (Some(auth), Some(token)) = (&mut route.auth, &endpoint.actor) {
            auth.token.clone_from(token);
            t.get_mut("http_headers")
                .and_then(Item::as_table_like_mut)
                .context("供应商 http_headers 格式无效")?
                .insert(ACTOR, value(token));
        }
        route.local = format!("http://127.0.0.1:{port}/codex-skin/{}/v1", endpoint.path_id);
        replace(t, key, &route.local);
        let journal = dir.join(JOURNAL);
        ensure!(!journal.exists(), "上次网关配置尚未恢复");
        settings::atomic_write(&dir.join(RESUME), &serde_json::to_vec(&endpoint)?)?;
        settings::atomic_write(&journal, &serde_json::to_vec(&route)?)?;
        if let Err(e) = commit(&route.path, &before, doc) {
            let _ = fs::remove_file(journal);
            return Err(e);
        }
        Ok((route, listener))
    }

    pub fn local_token(&self) -> Option<&str> {
        self.auth.as_ref().map(|auth| auth.token.as_str())
    }

    pub fn matches(&self) -> bool {
        fs::read_to_string(&self.path)
            .ok()
            .and_then(|s| parse(&s).ok())
            .is_some_and(|mut doc| self.matches_doc(&mut doc))
    }

    fn matches_doc(&self, doc: &mut DocumentMut) -> bool {
        active(doc) == self.provider
            && (self.search_only
                || doc
                    .get("features")
                    .and_then(|f| f.get("image_generation"))
                    .and_then(Item::as_bool)
                    == Some(true))
            && table(doc, &self.provider).is_ok_and(|t| {
                t.get(url_key(&self.provider)).and_then(Item::as_str) == Some(&self.local)
                    && (!self.search
                        || (t.get("supports_websockets").and_then(Item::as_bool) != Some(true)
                            && t.get("wire_api")
                                .is_none_or(|v| v.as_str() == Some("responses"))))
                    && self.auth.as_ref().is_none_or(|auth| {
                        auth.matches(t)
                            && t.get("requires_openai_auth").and_then(Item::as_bool) == Some(false)
                    })
            })
    }

    // Keep the listener and cached client credentials when a relay restores
    // its own URL. Only write if the resulting document matches the live route.
    pub fn repair(&self, dir: &Path) -> Result<Repair> {
        let before = fs::read_to_string(&self.path)?;
        let mut doc = parse(&before)?;
        if self.matches_doc(&mut doc) {
            return Ok(Repair::Current);
        }
        if active(&doc) != self.provider
            || !dir.join(JOURNAL).is_file()
            || self.path != config_path()?.canonicalize()?
            || (!self.search_only
                && doc
                    .get("features")
                    .and_then(|f| f.get("image_generation"))
                    .and_then(Item::as_bool)
                    != Some(true))
        {
            return Ok(Repair::Manual);
        }
        let key = url_key(&self.provider);
        let t = table(&mut doc, &self.provider)?;
        let url = t
            .get(key)
            .map(|v| v.as_str().context("供应商地址无效"))
            .transpose()?;
        if url != self.original.as_deref() {
            // A local API relay can register after Skin has started. Follow it
            // only when the same unambiguous selection as a cold start exists.
            if self.provider == "openai"
                && self.api_login
                && self.original.is_none()
                && url.and_then(|u| checked_url(u).ok()).is_some_and(|u| {
                    matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
                        && !u.path().contains("/codex-skin/")
                })
                && Selection::select(&mut doc)?.is_some()
            {
                return Ok(Repair::Relay);
            }
            return Ok(Repair::Manual);
        }
        replace(t, key, &self.local);
        if !self.matches_doc(&mut doc) {
            return Ok(Repair::Manual);
        }
        commit(&self.path, &before, doc)?;
        Ok(Repair::Restored)
    }

    pub fn recover(dir: &Path, config: &Path) -> Result<()> {
        let journal = dir.join(JOURNAL);
        if !journal.try_exists()? {
            return Ok(());
        }
        let route: Self = serde_json::from_slice(&fs::read(&journal)?)?;
        ensure!(
            config.canonicalize()? == route.path,
            "Codex 配置路径已改变，请使用原 CODEX_HOME 恢复网关"
        );
        let before = fs::read_to_string(&route.path)?;
        let mut doc = parse(&before)?;
        if let Ok(t) = table(&mut doc, &route.provider) {
            if route.restore_ws
                && t.get("supports_websockets").and_then(Item::as_bool) == Some(false)
            {
                set_ws(t, true);
            }
            if let Some(auth) = &route.auth {
                auth.restore(t);
            }
            let key = url_key(&route.provider);
            if t.get(key).and_then(Item::as_str) == Some(&route.local) {
                if let Some(url) = route.original {
                    replace(t, key, &url);
                } else {
                    t.remove(key);
                }
            }
        }
        if let Some(selection) = route.selection
            && let Some(scope) = selection.scope(&mut doc)
            && scope.get("model_provider").and_then(Item::as_str) == Some(&route.provider)
        {
            if selection.explicit {
                replace(scope, "model_provider", "openai");
            } else {
                scope.remove("model_provider");
            }
        }
        if (route.added_feature || route.added_animation)
            && let Some(features) = doc.get_mut("features").and_then(Item::as_table_like_mut)
        {
            for (key, added) in [
                ("image_generation", route.added_feature),
                (ANIMATION, route.added_animation),
            ] {
                if added && features.get(key).and_then(Item::as_bool) == Some(true) {
                    features.remove(key);
                }
            }
            if route.created_features && features.is_empty() {
                doc.remove("features");
            }
        }
        commit(&route.path, &before, doc)?;
        fs::remove_file(journal)?;
        Ok(())
    }
}

fn set_ws(t: &mut dyn TableLike, enabled: bool) {
    if let Some(item) = t
        .get_mut("supports_websockets")
        .and_then(Item::as_value_mut)
    {
        let decor = item.decor().clone();
        *item = toml_edit::Value::from(enabled);
        *item.decor_mut() = decor;
    }
}

fn active(doc: &DocumentMut) -> &str {
    doc.get("profile")
        .and_then(Item::as_str)
        .and_then(|id| doc.get("profiles")?.get(id)?.get("model_provider"))
        .or_else(|| doc.get("model_provider"))
        .and_then(Item::as_str)
        .unwrap_or("openai")
}

// Only project public configuration fields. Never send the document, local
// path identifier, headers or credentials across the worker boundary.
pub(super) fn configured(path: &Path, route: Option<&Route>) -> Option<Value> {
    let mut doc = parse(&fs::read_to_string(path).ok()?).ok()?;
    let matched = route.is_some_and(|r| r.matches_doc(&mut doc));
    let provider = active(&doc).to_owned();
    let model = doc.get("profile")
        .and_then(Item::as_str)
        .and_then(|id| doc.get("profiles")?.get(id)?.get("model"))
        .or_else(|| doc.get("model"))
        .and_then(Item::as_str)
        .map(str::to_owned);
    let t = table(&mut doc, &provider).ok()?;
    let address = t.get(url_key(&provider)).and_then(Item::as_str);
    let credential = ["experimental_bearer_token", "env_key", "auth", "credential_file"]
        .iter().any(|name| t.contains_key(name));
    Some(json!({
        "provider": provider,
        "model": model,
        "address": address.and_then(overview::endpoint),
        "matched": matched,
        "viaSkin": address.is_some_and(|url| url.contains("/codex-skin/")),
        "credential": credential,
        "websocket": t.get("supports_websockets").and_then(Item::as_bool),
        "responses": t.get("wire_api").is_none_or(|v| v.as_str() == Some("responses")),
    }))
}

impl Route {
    pub(super) fn current_journal(dir: &Path) -> Option<Self> {
        let route: Self = serde_json::from_slice(&fs::read(dir.join(JOURNAL)).ok()?).ok()?;
        (route.path == config_path().ok()?.canonicalize().ok()? && route.matches()).then_some(route)
    }

    pub(super) fn configured(&self) -> Option<Value> {
        configured(&self.path, Some(self))
    }

    pub(super) fn summary(&self, api_login: bool) -> Value {
        json!({
            "provider": self.provider,
            "temporary": self.selection.is_some(),
            "localAuth": self.auth.is_some(),
            "local": overview::endpoint(&self.local),
            "upstream": overview::endpoint(proxy::upstream(self.original.as_deref(), api_login)),
            "defaultLogin": self.original.is_none(),
            "apiLogin": api_login,
        })
    }
}
