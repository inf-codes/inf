use super::{API, Catalog, Entry, Manifest, Status, valid_id};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::LazyLock};
use url::Url;

const CATALOG: &str = include_str!("../../plugin-marketplace/marketplace.json");

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Translation {
    title: String,
    description: String,
    category: String,
    tags: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Listing {
    marketplace: String,
    source: String,
    description: String,
    category: String,
    tags: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    locales: BTreeMap<String, Translation>,
}

impl Listing {
    pub(super) fn external(
        marketplace: &str,
        source: String,
        description: String,
        category: String,
        tags: Vec<String>,
    ) -> Self {
        Self {
            marketplace: marketplace.into(),
            source,
            description,
            category,
            tags,
            locales: BTreeMap::new(),
        }
    }

    pub(super) fn origin(&self) -> (&str, &str) {
        (&self.marketplace, &self.source)
    }

    pub(super) fn valid_external(&self) -> bool {
        let name = &self.marketplace;
        let text = |s: &str, limit| {
            !s.trim().is_empty() && s.len() <= limit && !s.chars().any(char::is_control)
        };
        if name == "inf.codes"
            || name.len() > 64
            || !name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
            || !name.bytes().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-' | b'_')
            })
            || !text(&self.source, 512)
            || !text(&self.description, 1024)
            || !text(&self.category, 120)
            || self.tags.len() > 24
            || !self.tags.iter().all(|s| text(s, 64))
            || !self.locales.is_empty()
        {
            return false;
        }
        if let Some(path) = self.source.strip_prefix("path:") {
            return !path.is_empty()
                && !path.contains(['\\', ':'])
                && path
                    .split('/')
                    .all(|segment| !segment.is_empty() && segment != "..");
        }
        Url::parse(&self.source).is_ok_and(|url| {
            url.scheme() == "https"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Marketplace {
    name: String,
    plugins: Vec<Builtin>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Builtin {
    api: u32,
    id: String,
    version: String,
    title: String,
    slot: Option<String>,
    methods: Vec<String>,
    calls: Vec<String>,
    required: bool,
    #[serde(rename = "defaultEnabled")]
    default_enabled: Option<bool>,
    source: String,
    description: String,
    category: String,
    tags: Vec<String>,
    locales: BTreeMap<String, Translation>,
}

pub(super) static OFFICIAL: LazyLock<BTreeMap<String, Entry>> = LazyLock::new(|| {
    let catalog: Marketplace = serde_json::from_str(CATALOG).expect("invalid embedded marketplace");
    assert_eq!(catalog.name, "inf.codes");
    let mut entries = BTreeMap::new();
    for plugin in catalog.plugins {
        assert!(valid_id(&plugin.id) && plugin.api == API);
        assert_eq!(plugin.source, format!("builtin:{}", plugin.id));
        let enabled = plugin.default_enabled.unwrap_or(true);
        assert!(enabled || !plugin.required, "Disabled required plugin");
        let id = plugin.id;
        let entry = Entry {
            manifest: Manifest {
                api: plugin.api,
                id: id.clone(),
                title: plugin.title,
                version: plugin.version,
                slot: plugin.slot,
                methods: plugin.methods,
                calls: plugin.calls,
                settings: vec![],
            },
            status: if enabled {
                Status::Enabled
            } else {
                Status::Disabled
            },
            required: plugin.required,
            digest: None,
            revision: 0,
            writer: String::new(),
            listing: Some(Listing {
                marketplace: catalog.name.clone(),
                source: plugin.source,
                description: plugin.description,
                category: plugin.category,
                tags: plugin.tags,
                locales: plugin.locales,
            }),
        };
        assert!(entries.insert(id, entry).is_none(), "duplicate plugin ID");
    }
    entries
});

impl Default for Catalog {
    fn default() -> Self {
        Self(OFFICIAL.clone())
    }
}
