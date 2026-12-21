use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub type SidecarResult<T> = Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStatus {
    #[default]
    Pending,
    Approved,
    Rejected,
    Synced,
    Ignored,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    Image,
    Psd,
    Spine,
    Font,
    Audio,
    Video,
    Text,
    Model3d,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AssetLocator {
    Disk {
        #[serde(rename = "absPath")]
        abs_path: String,
    },
    Cas {
        #[serde(rename = "vaultId")]
        vault_id: String,
        sha256: String,
    },
    Virtual {
        #[serde(rename = "pluginId")]
        plugin_id: String,
        uri: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRef {
    pub workspace_id: String,
    pub rel_path: String,
    #[serde(default)]
    pub revision_id: Option<String>,
    #[serde(default)]
    pub content_hash: Option<String>,
    pub locator: AssetLocator,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetEntry {
    pub asset_ref: AssetRef,
    pub kind: AssetKind,
    pub mime_type: String,
    pub size_bytes: u64,
    pub modified_ms: i64,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub metadata_only: bool,
    #[serde(default)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectedEntryItem {
    pub change: String,
    #[serde(default)]
    pub prev_rel_path: Option<String>,
    #[serde(default)]
    pub content_hash: String,
    #[serde(default)]
    pub source_path: Option<String>,
    pub asset: AssetEntry,
    #[serde(default)]
    pub old_asset: Option<AssetEntry>,
}

pub fn extension_lower(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn resolve_asset_review_hash(asset: &AssetEntry) -> String {
    if let Some(h) = asset
        .asset_ref
        .content_hash
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        return h.to_string();
    }
    if let AssetLocator::Cas { sha256, .. } = &asset.asset_ref.locator {
        if !sha256.trim().is_empty() {
            return sha256.clone();
        }
    }
    format!("live:{}:{}", asset.size_bytes, asset.modified_ms)
}
