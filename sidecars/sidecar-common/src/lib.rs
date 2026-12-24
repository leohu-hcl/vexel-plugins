use std::collections::BTreeMap;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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
    #[serde(default)]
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

#[derive(Debug, Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

pub fn extension_lower(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn normalize_rel_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_string()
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

pub fn plugin_data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("VEXEL_PLUGIN_DIR") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join(".data");
        }
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".data")
}

/// Runs a standard newline-delimited JSON-RPC 2.0 stdio loop, silently consuming
/// JSON-RPC notifications (such as `vexel/localeChanged`) without writing a response.
pub fn run_jsonrpc_stdio_loop<F>(mut dispatch: F)
where
    F: FnMut(&str, Value, &str) -> SidecarResult<Value>,
{
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut current_locale =
        std::env::var("VEXEL_LOCALE").unwrap_or_else(|_| "zh-CN".to_string());

    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: RpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Invalid JSON-RPC request: {e}") }
                });
                let _ = writeln!(out, "{err_resp}");
                let _ = out.flush();
                continue;
            }
        };

        // Handle JSON-RPC 2.0 notifications (no id) silently without replying
        if req.id.is_null() {
            if req.method == "vexel/localeChanged" {
                if let Some(loc) = req.params.get("locale").and_then(|v| v.as_str()) {
                    current_locale = loc.to_string();
                }
            }
            continue;
        }

        let resp = match dispatch(&req.method, req.params, &current_locale) {
            Ok(result) => json!({
                "jsonrpc": "2.0",
                "id": req.id,
                "result": result,
            }),
            Err(msg) => json!({
                "jsonrpc": "2.0",
                "id": req.id,
                "error": { "code": -32000, "message": msg },
            }),
        };
        if writeln!(out, "{resp}").is_err() || out.flush().is_err() {
            break;
        }
    }
}
