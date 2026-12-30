use super::*;
use anyhow::{anyhow, bail};
use reqwest::Client;
use std::{collections::BTreeMap, time::Instant};

const SERVICE_ID: &str = "com.pubbleup.codexskin.search";

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(super) enum Provider {
    #[default]
    Tavily,
    Exa,
}
#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Mode {
    #[default]
    Direct,
    NativeFirst,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Settings {
    pub(super) enabled: bool,
    pub(super) provider: Provider,
    mode: Mode,
    limit: u8,
    #[serde(default)]
    pub(super) credentials: BTreeMap<Provider, String>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: Provider::Tavily,
            mode: Mode::Direct,
            limit: 5,
            credentials: BTreeMap::new(),
        }
    }
}

pub(super) struct Search {
    pub mode: Mode,
    pub provider: Provider,
    pub limit: u8,
    pub key: String,
    #[cfg(test)]
    pub endpoint: Option<String>,
}

impl Provider {
    pub(super) fn endpoint(self) -> &'static str {
        match self {
            Self::Tavily => "https://api.tavily.com/search",
            Self::Exa => "https://api.exa.ai/search",
        }
    }

    pub(super) fn scope(self) -> &'static str {
        match self {
            Self::Tavily => "search/Tavily",
            Self::Exa => "search/Exa",
        }
    }
}

impl Settings {
    pub(super) fn migrate(
        &mut self,
        mut import: impl FnMut(&str, &str, &str) -> Result<Option<String>>,
    ) -> Result<()> {
        for (provider, old) in std::mem::take(&mut self.credentials) {
            if let Some(id) = import(SERVICE_ID, &old, provider.scope())? {
                self.credentials.insert(provider, id);
            }
        }
        Ok(())
    }
    pub(super) fn load(dir: &Path) -> Result<Self> {
        storage::service(&storage::open(dir)?, SEARCH)
    }
    pub(super) fn saved_service(&self, dir: &Path, db: &Connection) -> Result<Search> {
        let id = self
            .credentials
            .get(&self.provider)
            .context("请填写当前搜索服务的 API Key")?;
        self.service(&vault::read(dir, db, id, self.provider.scope())?)
    }
    fn service(&self, key: &str) -> Result<Search> {
        ensure!((1..=10).contains(&self.limit), "搜索结果数量应为 1 到 10");
        ensure!(
            !key.is_empty() && key.bytes().all(|b| b.is_ascii_graphic()),
            "API Key 格式错误"
        );
        Ok(Search {
            mode: self.mode,
            provider: self.provider,
            limit: self.limit,
            key: key.to_owned(),
            #[cfg(test)]
            endpoint: None,
        })
    }
    pub(super) fn status(&self, g: &Gateway) -> Value {
        let running =
            g.services().search.is_some() && g.running.as_ref().is_some_and(|r| r.route.matches());
        let activity = g.running.as_ref().map(|r| r.monitor.lock().unwrap());
        let error = if self.enabled && !running && g.search_error.is_empty() {
            "供应商配置已变化。若未自动恢复，请检查当前供应商。"
        } else {
            &g.search_error
        };
        json!({"enabled":self.enabled,"provider":self.provider,"mode":self.mode,"limit":self.limit,
            "keys":self.credentials.keys().collect::<Vec<_>>(),"running":running,"error":error,
            "count":activity.as_ref().map_or(0,|a|a.searches),"last":activity.as_ref().map(|a|&a.search_status)})
    }
}

pub(super) async fn action(
    state: &Store,
    gateway: &super::Client,
    op: &str,
    data: Value,
) -> Result<Value> {
    let guard = state.mutate.lock().await;
    let dir = &state.dir;
    let old = Settings::load(dir)?;
    if op == "search_status" {
        return gateway.status(dir, true, state.isolated, old.enabled).await;
    }
    ensure!(!state.isolated, "隔离模式下不能更改联网搜索");
    let mut cfg = old.clone();
    let mut replacement = None;
    match op {
        "search_disable" => cfg.enabled = false,
        "search_clear" => {
            let provider: Provider = serde_json::from_value(data["config"]["provider"].clone())?;
            if provider == cfg.provider {
                cfg.enabled = false;
            }
            cfg.credentials.remove(&provider);
        }
        "search_test" | "search_save" => {
            cfg = serde_json::from_value(data["config"].clone()).context("搜索配置无效")?;
            cfg.credentials = old.credentials.clone();
            let key = data["key"].as_str().unwrap_or_default().trim();
            let service = if key.is_empty() {
                cfg.saved_service(dir, &storage::open(dir)?)?
            } else {
                cfg.service(key)?
            };
            if op == "search_test" {
                drop(guard);
                let start = Instant::now();
                let results = service
                    .query(
                        &proxy::client()?,
                        "Rust programming language",
                        &Domains::default(),
                    )
                    .await?;
                return Ok(json!({"results":results,"ms":start.elapsed().as_millis()}));
            }
            if !key.is_empty() {
                let id = uuid::Uuid::new_v4().to_string();
                replacement = Some(vault::seal(dir, &id, cfg.provider.scope(), key)?);
                cfg.credentials.insert(cfg.provider, id);
            }
        }
        _ => bail!("未知搜索操作"),
    }
    gateway.apply(dir, Request::Search(cfg, replacement)).await
}

#[derive(Default)]
pub(super) struct Domains {
    include: Vec<String>,
    exclude: Vec<String>,
}
impl Domains {
    pub fn parse(tool: &Value) -> Result<Self> {
        ensure!(
            tool["external_web_access"] != false,
            "当前搜索仅允许缓存，无法使用第三方实时搜索"
        );
        ensure!(
            [
                "allowed_domains",
                "blocked_domains",
                "excluded_domains",
                "domains"
            ]
            .iter()
            .all(|key| tool.get(*key).is_none()),
            "无法识别搜索域名限制"
        );
        let filters = &tool["filters"];
        if filters.is_null() {
            return Ok(Self::default());
        }
        let fields = filters.as_object().context("搜索域名限制格式无效")?;
        ensure!(
            fields.keys().all(|k| matches!(
                k.as_str(),
                "allowed_domains" | "blocked_domains" | "excluded_domains"
            )),
            "不支持当前搜索限制"
        );
        let list = |key: &str| -> Result<Vec<String>> {
            let Some(value) = fields.get(key) else {
                return Ok(vec![]);
            };
            if value.is_null() {
                return Ok(vec![]);
            }
            let items = value.as_array().context("搜索域名列表无效")?;
            ensure!(
                key != "allowed_domains" || !items.is_empty(),
                "允许搜索的域名列表为空"
            );
            items
                .iter()
                .map(|v| {
                    let domain = v.as_str().context("搜索域名无效")?.to_ascii_lowercase();
                    ensure!(
                        domain.len() <= 253
                            && domain.split('.').all(|part| !part.is_empty()
                                && part.len() <= 63
                                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
                        "无法保留搜索域名限制，请使用完整域名"
                    );
                    Ok(domain)
                })
                .collect()
        };
        let mut exclude = list("blocked_domains")?;
        exclude.extend(list("excluded_domains")?);
        Ok(Self {
            include: list("allowed_domains")?,
            exclude,
        })
    }

    fn accepts(&self, host: &str) -> bool {
        let host = host.trim_end_matches('.');
        let matches = |domain: &String| {
            host == domain
                || host
                    .strip_suffix(domain.as_str())
                    .is_some_and(|prefix| prefix.ends_with('.'))
        };
        (self.include.is_empty() || self.include.iter().any(matches))
            && !self.exclude.iter().any(matches)
    }
}

impl Search {
    pub fn name(&self) -> &'static str {
        match self.provider {
            Provider::Tavily => "Tavily",
            Provider::Exa => "Exa",
        }
    }

    pub async fn query(&self, http: &Client, query: &str, domains: &Domains) -> Result<Vec<Value>> {
        self.query_with_timeout(http, query, domains, Duration::from_secs(20))
            .await
    }
    pub(super) async fn query_with_timeout(
        &self,
        http: &Client,
        query: &str,
        domains: &Domains,
        timeout: Duration,
    ) -> Result<Vec<Value>> {
        ensure!(
            !query.trim().is_empty() && query.chars().count() <= 400,
            "搜索关键词为空或过长"
        );
        let tavily = self.provider == Provider::Tavily;
        let (url, mut body, allow, deny) = if tavily {
            ensure!(
                domains.include.len() <= 300 && domains.exclude.len() <= 150,
                "域名限制超过 Tavily 支持范围"
            );
            (
                self.provider.endpoint(),
                json!({"query":query,"max_results":self.limit,"search_depth":"basic"}),
                "include_domains",
                "exclude_domains",
            )
        } else {
            ensure!(
                domains.include.is_empty() || domains.exclude.is_empty(),
                "Exa 无法同时应用包含和排除域名"
            );
            (
                self.provider.endpoint(),
                json!({"query":query,"numResults":self.limit,"contents":{"highlights":true}}),
                "includeDomains",
                "excludeDomains",
            )
        };
        if !domains.include.is_empty() {
            body[allow] = json!(domains.include)
        }
        if !domains.exclude.is_empty() {
            body[deny] = json!(domains.exclude)
        }
        #[cfg(test)]
        let url = self.endpoint.as_deref().unwrap_or(url);
        let request = http.post(url).json(&body).timeout(timeout);
        let request = if tavily {
            request.bearer_auth(&self.key)
        } else {
            request.header("x-api-key", &self.key)
        };
        let failure = |e: reqwest::Error| {
            if e.is_timeout() {
                anyhow!("搜索超时")
            } else {
                anyhow!("无法连接搜索服务")
            }
        };
        let mut response = request.send().await.map_err(failure)?;
        match response.status().as_u16() {
            200..=299 => {}
            401 | 403 => bail!("搜索密钥无效或没有权限"),
            402 | 432 | 433 => bail!("搜索额度不足"),
            429 => bail!("搜索请求受限，请检查额度或稍后重试"),
            code => bail!("搜索服务返回 HTTP {code}，请检查请求和域名限制"),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(failure)? {
            ensure!(bytes.len() + chunk.len() <= 4 * 1024 * 1024, "搜索响应过大");
            bytes.extend_from_slice(&chunk);
        }
        let result: Value =
            serde_json::from_slice(&bytes).map_err(|_| anyhow!("搜索响应格式无效"))?;
        let rows = result["results"]
            .as_array()
            .context("搜索服务没有返回结果列表")?;
        let mut results = vec![];
        for item in rows {
            let Some(url) = item["url"].as_str().and_then(|s| Url::parse(s).ok()) else {
                continue;
            };
            if !matches!(url.scheme(), "https" | "http")
                || !url.username().is_empty()
                || url.password().is_some()
                || !url.host_str().is_some_and(|host| domains.accepts(host))
            {
                continue;
            }
            let content = if let Some(highlights) = item["highlights"].as_array() {
                highlights
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                item["content"]
                    .as_str()
                    .or_else(|| item["text"].as_str())
                    .unwrap_or_default()
                    .to_string()
            };
            results.push(json!({"title":item["title"].as_str().unwrap_or_default().chars().take(300).collect::<String>(),"url":url.as_str(),"snippet":content.chars().take(1600).collect::<String>()}));
            if results.len() >= self.limit as usize {
                break;
            }
        }
        ensure!(
            rows.is_empty() || !results.is_empty(),
            "没有满足域名限制的有效结果"
        );
        Ok(results)
    }
}
