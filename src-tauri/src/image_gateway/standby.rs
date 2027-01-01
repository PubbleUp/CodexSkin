//! @author PubbleUp
//! Select a destination before forwarding a fresh request. Never replay a body.
use super::*;
use axum::{
    extract::Request,
    http::{HeaderMap, HeaderValue, header},
};
use rusqlite::OptionalExtension;
use std::time::Instant;
const KEY: &str = "usage-standby";
#[derive(Clone, Serialize, Deserialize)]
struct Config {
    url: String,
    mode: String,
    threshold: u32,
    cooldown: u64,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            url: String::new(),
            mode: "primary".into(),
            threshold: 3,
            cooldown: 120,
        }
    }
}
fn load(db: &Connection) -> Result<Config> {
    let raw: Option<String> = db
        .query_row("SELECT value FROM services WHERE name=?1", [KEY], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(raw
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default())
}
fn validate(c: &Config) -> Result<Url> {
    ensure!(
        matches!(c.mode.as_str(), "primary" | "manual" | "auto")
            && (1..=10).contains(&c.threshold)
            && (10..=3600).contains(&c.cooldown),
        "线路参数无效"
    );
    let u = Url::parse(&c.url).context("请填写完整的备用服务地址")?;
    ensure!(
        (u.scheme() == "https"
            || u.scheme() == "http"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
            && u.has_host()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && matches!(u.path(), "/" | "/v1" | "/v1/"),
        "仅支持 HTTPS 或本机 HTTP，路径为 / 或 /v1，不能包含凭据或参数"
    );
    Ok(u)
}
pub(super) fn settings(dir: &Path, data: Value) -> Result<Value> {
    let mut db = storage::open(dir)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let old = load(&tx)?;
    let mut c = old.clone();
    if data["clear"] == true {
        vault::remove(&tx, KEY)?;
        c = Config::default();
        storage::save_service(&tx, KEY, &c)?;
    } else if let Some(value) = data.get("config") {
        c = serde_json::from_value(value.clone()).context("无效的线路设置")?;
        let url = validate(&c)?;
        if let Some(route) = Route::current_journal(dir) {
            for other in [
                route.local.as_str(),
                proxy::upstream(route.original.as_deref(), route.api_login),
            ] {
                ensure!(
                    url.origin() != Url::parse(other)?.origin(),
                    "备用服务不能指向当前网关或主线路"
                )
            }
        }
        if let Some(k) = data["key"].as_str().filter(|s| !s.is_empty()) {
            ensure!(k.len() <= 4096, "密钥过长");
            let sealed = vault::seal(dir, KEY, &c.url, k)?;
            vault::remove(&tx, KEY)?;
            vault::insert(&tx, KEY, &sealed)?;
        } else {
            ensure!(
                old.url == c.url && !old.url.is_empty(),
                "更换地址时请重新输入备用密钥"
            );
        }
        storage::save_service(&tx, KEY, &c)?;
    }
    tx.commit()?;
    Ok(json!(c))
}
#[derive(Default)]
struct Health {
    failed: u32,
    until: Option<Instant>,
    primary: String,
    config: String,
}
impl Health {
    fn choose(&mut self, c: &Config, primary: &str, now: Instant) -> bool {
        let version = format!("{}:{}:{}:{}", c.mode, c.url, c.threshold, c.cooldown);
        if self.primary != primary || self.config != version {
            *self = Self {
                primary: primary.into(),
                config: version,
                ..Default::default()
            };
        }
        if c.mode != "auto" {
            return c.mode == "manual";
        }
        if let Some(until) = self.until {
            if until > now {
                return true;
            }
            self.failed = 0;
            self.until = None;
        }
        if self.failed >= c.threshold {
            self.until = Some(now + Duration::from_secs(c.cooldown));
            return true;
        }
        false
    }
}
#[derive(Clone)]
pub(super) struct Router {
    dir: PathBuf,
    stats: Arc<Mutex<Health>>,
}
impl Router {
    pub fn new(dir: &Path) -> Self {
        Self {
            dir: dir.into(),
            stats: Default::default(),
        }
    }
    pub fn observe(&self, s: &analytics::Sample) {
        let mut h = self.stats.lock().unwrap();
        if s.provider != h.primary || s.record["reason"] == "cancelled" {
            return;
        }
        let fail = matches!(s.record["status"].as_u64(), Some(500..=599))
            || matches!(
                s.record["reason"].as_str(),
                Some("read_error" | "early_eof" | "first_timeout" | "idle_timeout")
            );
        h.failed = if fail { h.failed.saturating_add(1) } else { 0 };
    }
    pub fn status(&self) -> Value {
        let h = self.stats.lock().unwrap();
        json!({"failed":h.failed,"remaining":h.until.map(|t|t.saturating_duration_since(Instant::now()).as_secs()).unwrap_or_default()})
    }
    pub async fn prepare(&self, req: &mut Request, primary: &str) -> Result<Option<String>> {
        if req.uri().query().is_some()
            || req.headers().contains_key("x-codex-turn-state")
            || req.headers().contains_key(header::CONTENT_ENCODING)
        {
            return Ok(None);
        }
        let origin = Url::parse(primary)?.origin().ascii_serialization();
        let local = req
            .headers()
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let router = self.clone();
        let selected = tokio::task::spawn_blocking(move || -> Result<_> {
            let db = storage::open(&router.dir)?;
            db.busy_timeout(Duration::from_millis(100))?;
            let c = load(&db)?;
            if !router
                .stats
                .lock()
                .unwrap()
                .choose(&c, &origin, Instant::now())
            {
                return Ok(None);
            }
            let dest = validate(&c)?;
            ensure!(
                dest.origin().ascii_serialization() != origin
                    && !(dest
                        .host_str()
                        .is_some_and(|h| matches!(h, "127.0.0.1" | "localhost" | "[::1]"))
                        && dest.port_or_known_default()
                            == local.rsplit(':').next().and_then(|p| p.parse().ok())),
                "无效线路"
            );
            let key = vault::read(&router.dir, &db, KEY, &c.url)?;
            Ok(Some((c.url, key)))
        })
        .await??;
        let Some((url, key)) = selected else {
            return Ok(None);
        };
        let mut headers = HeaderMap::new();
        for name in [header::CONTENT_TYPE, header::ACCEPT] {
            if let Some(h) = req.headers().get(&name) {
                headers.insert(name, h.clone());
            }
        }
        let mut auth = HeaderValue::from_str(&format!("Bearer {key}"))?;
        auth.set_sensitive(true);
        headers.insert(header::AUTHORIZATION, auth);
        *req.headers_mut() = headers;
        Ok(Some(url))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cooldown_and_explicit_opt_in() -> Result<()> {
        let now = Instant::now();
        let mut c = Config {
            url: "https://backup.example/v1".into(),
            ..Default::default()
        };
        let mut h = Health::default();
        assert!(!h.choose(&c, "first", now));
        h.failed = 9;
        assert!(!h.choose(&c, "first", now));
        c.mode = "auto".into();
        assert!(!h.choose(&c, "first", now));
        h.failed = 3;
        assert!(h.choose(&c, "first", now));
        assert!(h.choose(&c, "first", now + Duration::from_secs(119)));
        assert!(!h.choose(&c, "first", now + Duration::from_secs(120)));
        c.url = "http://remote.example/v1".into();
        assert!(validate(&c).is_err());
        Ok(())
    }
    #[tokio::test]
    async fn alternate_never_inherits_primary_credentials() -> Result<()> {
        let dir = tempfile::tempdir()?;
        storage::initialize(dir.path(), true)?;
        let router = Router::new(dir.path());
        let cfg =
            json!({"url":"https://backup.example/v1","mode":"manual","threshold":2,"cooldown":30});
        let reply = settings(dir.path(), json!({"config":cfg,"key":"alternate-test"}))?;
        assert!(!reply.to_string().contains("alternate-test"));
        let mut req = Request::builder()
            .header("authorization", "Bearer primary-test")
            .header("cookie", "private")
            .header("x-key", "private")
            .body(axum::body::Body::empty())?;
        assert!(
            router
                .prepare(&mut req, "https://main.example/v1")
                .await?
                .is_some()
        );
        assert_eq!(req.headers().len(), 1);
        assert_eq!(req.headers()["authorization"], "Bearer alternate-test");
        settings(dir.path(), json!({"clear":true}))?;
        assert!(
            router
                .prepare(&mut req, "https://main.example/v1")
                .await?
                .is_none()
        );
        Ok(())
    }
}
