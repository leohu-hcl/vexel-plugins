use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sidecar_common::{
    normalize_rel_path, plugin_data_dir, resolve_asset_review_hash, run_jsonrpc_stdio_loop,
    CollectedEntryItem, SidecarResult,
};
use uuid::Uuid;

mod sync;

use sync::{
    execute_sync, preview_sync, ExportSyncConfig, SyncExecutionResult, SyncHistoryEntry,
    SyncItemInput,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceOnlyParams {
    workspace_id: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetConfigParams {
    workspace_id: String,
    config: ExportSyncConfig,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncParams {
    workspace_id: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
    rel_paths: Option<Vec<String>>,
    config_override: Option<ExportSyncConfig>,
    nine_slice_map: Option<HashMap<String, [u32; 4]>>,
    human_notes_by_path: Option<HashMap<String, String>>,
}

struct SyncStore {
    root_dir: PathBuf,
    configs_path: PathBuf,
    logs_path: PathBuf,
}

impl SyncStore {
    fn open(root_dir: PathBuf) -> SidecarResult<Self> {
        fs::create_dir_all(&root_dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
        fs::create_dir_all(root_dir.join("sync_backups"))
            .map_err(|e| format!("创建备份目录失败: {e}"))?;
        Ok(Self {
            configs_path: root_dir.join("configs.json"),
            logs_path: root_dir.join("sync_logs.json"),
            root_dir,
        })
    }

    fn backups_dir(&self) -> PathBuf {
        self.root_dir.join("sync_backups")
    }

    fn load_configs(&self) -> HashMap<String, ExportSyncConfig> {
        let Ok(raw) = fs::read_to_string(&self.configs_path) else {
            return HashMap::new();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    fn save_configs(&self, map: &HashMap<String, ExportSyncConfig>) -> SidecarResult<()> {
        let content =
            serde_json::to_string_pretty(map).map_err(|e| format!("序列化同步配置失败: {e}"))?;
        let tmp = self.configs_path.with_extension("json.tmp");
        fs::write(&tmp, content).map_err(|e| format!("写入临时同步配置失败: {e}"))?;
        fs::rename(&tmp, &self.configs_path).map_err(|e| format!("保存同步配置失败: {e}"))?;
        Ok(())
    }

    fn get_config(&self, workspace_id: &str) -> (ExportSyncConfig, bool) {
        let map = self.load_configs();
        match map.get(workspace_id) {
            Some(c) => (c.clone(), true),
            None => (ExportSyncConfig::default(), false),
        }
    }

    fn set_config(
        &self,
        workspace_id: &str,
        config: &ExportSyncConfig,
    ) -> SidecarResult<ExportSyncConfig> {
        let mut map = self.load_configs();
        map.insert(workspace_id.to_string(), config.clone());
        self.save_configs(&map)?;
        Ok(config.clone())
    }

    fn load_logs(&self) -> Vec<SyncHistoryEntry> {
        let Ok(raw) = fs::read_to_string(&self.logs_path) else {
            return Vec::new();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    fn save_logs(&self, logs: &[SyncHistoryEntry]) -> SidecarResult<()> {
        let content =
            serde_json::to_string_pretty(logs).map_err(|e| format!("序列化同步日志失败: {e}"))?;
        let tmp = self.logs_path.with_extension("json.tmp");
        fs::write(&tmp, content).map_err(|e| format!("写入临时同步日志失败: {e}"))?;
        fs::rename(&tmp, &self.logs_path).map_err(|e| format!("保存同步日志失败: {e}"))?;
        Ok(())
    }

    fn record_result(&self, res: &SyncExecutionResult) -> SidecarResult<SyncHistoryEntry> {
        let entry = SyncHistoryEntry {
            id: Uuid::new_v4().to_string(),
            workspace_id: res.workspace_id.clone(),
            target_root: res.target_root.clone(),
            exported_count: res.exported_count,
            overwritten_count: res.overwritten_count,
            skipped_identical_count: res.skipped_identical_count,
            failed_count: res.failed_count,
            unity_meta_updated_count: res.unity_meta_updated_count,
            backup_dir: res.backup_dir.clone(),
            created_ms: Utc::now().timestamp_millis(),
        };
        let mut logs = self.load_logs();
        logs.insert(0, entry.clone());
        logs.truncate(200);
        self.save_logs(&logs)?;
        Ok(entry)
    }

    fn list_logs(&self, workspace_id: &str, limit: usize) -> Vec<SyncHistoryEntry> {
        self.load_logs()
            .into_iter()
            .filter(|l| l.workspace_id == workspace_id)
            .take(limit.max(1))
            .collect()
    }

    fn delete_workspace(&self, workspace_id: &str) -> SidecarResult<()> {
        let mut cfgs = self.load_configs();
        if cfgs.remove(workspace_id).is_some() {
            self.save_configs(&cfgs)?;
        }
        let mut logs = self.load_logs();
        let before = logs.len();
        logs.retain(|l| l.workspace_id != workspace_id);
        if logs.len() != before {
            self.save_logs(&logs)?;
        }
        Ok(())
    }
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            total = total.saturating_add(dir_size_bytes(&path));
        } else if let Ok(meta) = entry.metadata() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

fn build_sync_inputs(req: &SyncParams) -> Vec<SyncItemInput> {
    let explicit: Option<HashSet<String>> = req.rel_paths.as_ref().map(|v| {
        v.iter()
            .map(|s| normalize_rel_path(s))
            .filter(|s| !s.is_empty())
            .collect()
    });

    let normalized_nine_slice: HashMap<String, [u32; 4]> = req
        .nine_slice_map
        .as_ref()
        .map(|m| {
            m.iter()
                .map(|(k, v)| (normalize_rel_path(k), *v))
                .collect()
        })
        .unwrap_or_default();

    let normalized_notes: HashMap<String, String> = req
        .human_notes_by_path
        .as_ref()
        .map(|m| {
            m.iter()
                .map(|(k, v)| (normalize_rel_path(k), v.clone()))
                .collect()
        })
        .unwrap_or_default();

    let mut out = Vec::new();
    for entry in &req.items {
        let rel = normalize_rel_path(&entry.asset.asset_ref.rel_path);
        if let Some(ref set) = explicit {
            if !set.contains(&rel) {
                continue;
            }
        }
        let Some(src_path) = entry
            .source_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
        else {
            continue;
        };
        let hash = if entry.content_hash.trim().is_empty() {
            resolve_asset_review_hash(&entry.asset)
        } else {
            entry.content_hash.clone()
        };
        let nine_slice_override = normalized_nine_slice.get(&rel).copied();
        let human_note = normalized_notes.get(&rel).cloned().unwrap_or_default();

        out.push(SyncItemInput {
            rel_path: rel,
            source_path: src_path,
            content_hash: hash,
            human_note,
            nine_slice_override,
        });
    }
    out
}

fn handle_method(store: &SyncStore, method: &str, params: Value) -> SidecarResult<Value> {
    match method {
        "unitySync.ping" | "ping" => {
            let backup_bytes = dir_size_bytes(&store.backups_dir());
            let log_count = store.load_logs().len();
            Ok(json!({
                "ok": true,
                "name": "vexel-unity-sync-sidecar",
                "version": env!("CARGO_PKG_VERSION"),
                "dataDir": store.root_dir.to_string_lossy(),
                "backupsDir": store.backups_dir().to_string_lossy(),
                "backupBytes": backup_bytes,
                "logCount": log_count,
            }))
        }
        "unitySync.getConfig" | "getConfig" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let (config, configured) = store.get_config(&body.workspace_id);
            Ok(json!({
                "config": config,
                "configured": configured,
            }))
        }
        "unitySync.setConfig" | "setConfig" => {
            let body: SetConfigParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let saved = store.set_config(&body.workspace_id, &body.config)?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "unitySync.preview" | "preview" => {
            let body: SyncParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let sync_cfg = match body.config_override.clone() {
                Some(c) => c,
                None => store.get_config(&body.workspace_id).0,
            };
            let sync_items = build_sync_inputs(&body);
            let preview = preview_sync(&body.workspace_id, &sync_cfg, &sync_items)?;
            serde_json::to_value(preview).map_err(|e| e.to_string())
        }
        "unitySync.execute" | "execute" => {
            let body: SyncParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let sync_cfg = match body.config_override.clone() {
                Some(c) => c,
                None => store.get_config(&body.workspace_id).0,
            };
            let sync_items = build_sync_inputs(&body);
            let res = execute_sync(
                &body.workspace_id,
                &store.backups_dir(),
                &sync_cfg,
                &sync_items,
            )?;
            let _ = store.record_result(&res);
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "unitySync.listLogs" | "listLogs" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let logs = store.list_logs(&body.workspace_id, body.limit.unwrap_or(20));
            serde_json::to_value(logs).map_err(|e| e.to_string())
        }
        "unitySync.deleteWorkspaceData" | "deleteWorkspaceData" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            store.delete_workspace(&body.workspace_id)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(format!("unknown unity-sync sidecar method '{method}'")),
    }
}

fn main() {
    let store = match SyncStore::open(plugin_data_dir()) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("failed to initialize vexel-unity-sync-sidecar: {err}");
            std::process::exit(1);
        }
    };

    run_jsonrpc_stdio_loop(|method, params, _locale| handle_method(&store, method, params));
}
