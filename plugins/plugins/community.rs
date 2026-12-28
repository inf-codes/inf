use super::{Bundle, Listing, LocalPlugin, MAX_BUNDLE, OFFICIAL, Plugins, valid_id};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, sync::LazyLock, time::Duration};

const INDEX: &str =
    "https://raw.githubusercontent.com/inf-codes/inf/main/plugin-marketplace/community.json";
const NAME: &str = "inf-community";
const MAX_INDEX: usize = 1024 * 1024;
const MAX_IMAGE: usize = 2 * 1024 * 1024;
static PACKAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(https://raw\.githubusercontent\.com/",
        r"([a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99})/",
        r"[a-f0-9]{40}/)([a-zA-Z0-9_-][a-zA-Z0-9_.-]*/)*",
        r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.json$",
    ))
    .unwrap()
});
static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([a-zA-Z0-9_-][a-zA-Z0-9_.-]*/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(png|jpe?g|webp)$")
        .unwrap()
});

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    name: String,
    plugins: Vec<Offer>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Offer {
    id: String,
    title: String,
    version: String,
    category: String,
    description: String,
    tags: Vec<String>,
    source: String,
    sha256: String,
    #[serde(default)]
    screenshots: Vec<Screenshot>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Screenshot {
    path: String,
    alt: String,
}

fn version(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split('.');
    let mut numbers = [0; 3];
    for number in &mut numbers {
        let part = parts.next()?;
        if part.len() > 9
            || (part.len() > 1 && part.starts_with('0'))
            || !part.bytes().all(|c| c.is_ascii_digit())
        {
            return None;
        }
        *number = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}

pub(super) fn newer(next: &str, previous: &str) -> bool {
    version(next)
        .zip(version(previous))
        .is_some_and(|(a, b)| a > b)
}

impl Offer {
    fn listing(&self) -> Result<Listing, &'static str> {
        let source = PACKAGE.captures(&self.source).ok_or("catalog")?;
        if source[2].eq_ignore_ascii_case("inf-codes/inf") {
            return Err("catalog");
        }
        // Keep ownership stable across commit pins without changing the
        // replicated listing format or loosening origin checks for other stores.
        Ok(Listing::external(
            NAME,
            format!("https://github.com/{}", &source[2]),
            self.description.clone(),
            self.category.clone(),
            self.tags.clone(),
        ))
    }

    fn valid(&self) -> bool {
        let text = |s: &str, max| {
            !s.trim().is_empty() && s.len() <= max && !s.chars().any(char::is_control)
        };
        let mut paths = BTreeSet::new();
        valid_id(&self.id)
            && !OFFICIAL.contains_key(&self.id)
            && text(&self.title, 120)
            && version(&self.version).is_some()
            && self.source.len() <= 512
            && self.listing().is_ok_and(|listing| listing.valid_external())
            && self.sha256.len() == 64
            && self
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
            && self.screenshots.len() <= 6
            && self.screenshots.iter().all(|shot| {
                text(&shot.alt, 240)
                    && shot.path.len() <= 256
                    && IMAGE.is_match(&shot.path)
                    && paths.insert(&shot.path)
            })
    }

    fn image_source(&self, index: usize) -> Result<String, &'static str> {
        let shot = self.screenshots.get(index).ok_or("changed")?;
        let source = PACKAGE.captures(&self.source).ok_or("catalog")?;
        Ok(format!("{}{}", &source[1], shot.path))
    }

    fn review(&self, plugins: &Plugins, bytes: &[u8]) -> Result<LocalPlugin, &'static str> {
        if hex::encode(Sha256::digest(bytes)) != self.sha256 {
            return Err("integrity");
        }
        let bundle: Bundle = serde_json::from_slice(bytes).map_err(|_| "manifest")?;
        if bundle.manifest.id != self.id
            || bundle.manifest.version != self.version
            || bundle.manifest.title != self.title
        {
            return Err("integrity");
        }
        bundle.validate().map_err(|_| "manifest")?;
        plugins.review_community(
            bundle,
            self.listing()?,
            self.source.clone(),
            self.sha256.clone(),
        )
    }
}

/// Only the fixed index and paths resolved from its validated records are
/// downloaded. Neither the webview nor plugin code supplies a network address.
pub struct CommunityCatalog(Vec<Offer>);

impl CommunityCatalog {
    pub async fn fetch() -> Result<Self, &'static str> {
        Self::parse(&download(INDEX, MAX_INDEX).await?)
    }

    fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        let index: Index = serde_json::from_slice(bytes).map_err(|_| "catalog")?;
        let mut ids = BTreeSet::new();
        if index.name != NAME
            || !index
                .plugins
                .iter()
                .all(|offer| offer.valid() && ids.insert(&offer.id))
        {
            return Err("catalog");
        }
        Ok(Self(index.plugins))
    }

    pub fn items(&self) -> Value {
        json!(self.0)
    }

    fn offer(&self, id: &str, sha256: &str) -> Result<&Offer, &'static str> {
        self.0
            .iter()
            .find(|item| item.id == id && item.sha256 == sha256)
            .ok_or("changed")
    }

    pub async fn screenshot(
        &self,
        id: &str,
        sha256: &str,
        index: usize,
    ) -> Result<Vec<u8>, &'static str> {
        let url = self.offer(id, sha256)?.image_source(index)?;
        download(&url, MAX_IMAGE).await
    }

    pub async fn review(
        &self,
        plugins: &Plugins,
        id: &str,
        sha256: &str,
    ) -> Result<LocalPlugin, &'static str> {
        let item = self.offer(id, sha256)?;
        let bytes = download(&item.source, MAX_BUNDLE).await?;
        item.review(plugins, &bytes)
    }
}

async fn download(url: &str, limit: usize) -> Result<Vec<u8>, &'static str> {
    static CLIENT: LazyLock<Result<reqwest::Client, &'static str>> = LazyLock::new(|| {
        #[expect(deprecated, reason = "Use the same rustls provider as the relay")]
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "download")
    });
    let client = CLIENT.as_ref().map_err(|_| "download")?;
    let mut response = client.get(url).send().await.map_err(|_| "download")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("download");
    }
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err("size");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "download")? {
        if bytes.len() + chunk.len() > limit {
            return Err("size");
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
#[path = "community_tests.rs"]
mod tests;
