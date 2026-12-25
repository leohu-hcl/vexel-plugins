use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::Utc;
use image::GenericImageView;
use serde::Deserialize;
use serde_json::{json, Value};
use sidecar_common::{
    extension_lower, normalize_rel_path, plugin_data_dir, resolve_asset_review_hash,
    run_jsonrpc_stdio_loop, CollectedEntryItem, SidecarResult,
};
use uuid::Uuid;

mod sync;
mod unity_bridge;

use sync::{
    execute_rename_with_meta, execute_sync, is_visual_ext, mime_for_ext, preview_sync,
    process_png_for_export, ExportSyncConfig, RenameMetaItemInput, SyncExecutionResult,
    SyncHistoryEntry, SyncItemInput,
};
use unity_bridge::{
    get_unity_bridge_status, install_unity_bridge, locate_in_unity, refresh_unity_assets,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameWithMetaParams {
    workspace_id: String,
    #[serde(default)]
    items: Vec<RenameMetaItemInput>,
    config_override: Option<ExportSyncConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrepareCompareParams {
    workspace_id: String,
    rel_path: String,
    source_path: String,
    target_abs_path: String,
    #[serde(default)]
    trim_transparent: bool,
    #[serde(default)]
    align_multiple_of_4: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnityBridgeTargetParams {
    target_root: String,
    #[serde(default)]
    wait_ack: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocateInUnityParams {
    target_root: String,
    target_abs_path: String,
    #[serde(default = "default_true")]
    focus_window: bool,
    #[serde(default)]
    refresh: bool,
}

fn default_true() -> bool {
    true
}

fn plugin_root_dir() -> PathBuf {
    if let Ok(p) = std::env::var("VEXEL_PLUGIN_DIR") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn plugin_id_str() -> String {
    std::env::var("VEXEL_PLUGIN_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "vexel.export.unity".to_string())
}

fn prune_compare_cache(compare_dir: &Path, max_files: usize) {
    let Ok(entries) = fs::read_dir(compare_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let mt = meta.modified().unwrap_or(UNIX_EPOCH);
            Some((p, mt))
        })
        .collect();
    if files.len() <= max_files {
        return;
    }
    files.sort_by(|a, b| b.1.cmp(&a.1));
    for (p, _) in files.into_iter().skip(max_files) {
        let _ = fs::remove_file(p);
    }
}

fn probe_image_dims(path: &Path) -> (Option<u32>, Option<u32>) {
    image::image_dimensions(path)
        .map(|(w, h)| (Some(w), Some(h)))
        .unwrap_or_else(|_| {
            image::open(path)
                .map(|img| {
                    let (w, h) = img.dimensions();
                    (Some(w), Some(h))
                })
                .unwrap_or((None, None))
        })
}

fn build_virtual_asset_entry(
    plugin_id: &str,
    cache_rel: &str,
    disk_path: &Path,
    ext: &str,
) -> SidecarResult<Value> {
    let meta = fs::metadata(disk_path).map_err(|e| format!("读取缓存对比文件失败: {e}"))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (width, height) = probe_image_dims(disk_path);
    let kind = if ext == "psd" || ext == "psb" {
        "psd"
    } else {
        "image"
    };
    Ok(json!({
        "assetRef": {
            "workspaceId": format!("__ext:{plugin_id}"),
            "relPath": cache_rel,
            "locator": {
                "kind": "virtual",
                "pluginId": plugin_id,
                "uri": cache_rel,
            }
        },
        "kind": kind,
        "mimeType": mime_for_ext(ext),
        "sizeBytes": meta.len(),
        "modifiedMs": modified_ms,
        "width": width,
        "height": height,
        "metadataOnly": false,
    }))
}

fn handle_prepare_compare(body: &PrepareCompareParams) -> SidecarResult<Value> {
    let src_path = PathBuf::from(body.source_path.trim());
    let dst_path = PathBuf::from(body.target_abs_path.trim());
    if !dst_path.is_file() {
        return Err(format!("Unity 目标文件不存在: {}", dst_path.display()));
    }
    if !src_path.is_file() {
        return Err(format!("工作区源文件不存在: {}", src_path.display()));
    }

    let ext = extension_lower(&body.rel_path);
    let ext_clean = if ext.is_empty() {
        extension_lower(&body.target_abs_path)
    } else {
        ext
    };
    if !is_visual_ext(&ext_clean) {
        return Ok(json!({
            "visualSupported": false,
            "relPath": body.rel_path,
            "message": "该资源类型不支持视觉 Diff 对比",
        }));
    }

    let plugin_id = plugin_id_str();
    let compare_dir = plugin_root_dir().join(".cache").join("compare");
    fs::create_dir_all(&compare_dir).map_err(|e| format!("创建对比缓存目录失败: {e}"))?;

    // 1. Materialize Unity existing target file into `.cache/compare/` for zero-Base64 streaming + pixelDiff
    let token = Uuid::new_v4().simple().to_string();
    let unity_name = format!("unity_{}.{}", &token[..12], ext_clean);
    let unity_rel = format!(".cache/compare/{unity_name}");
    let unity_cache_abs = compare_dir.join(&unity_name);
    fs::copy(&dst_path, &unity_cache_abs).map_err(|e| format!("拷贝 Unity 对比文件失败: {e}"))?;
    let left_entry = build_virtual_asset_entry(&plugin_id, &unity_rel, &unity_cache_abs, &ext_clean)?;

    // 2. If PNG trim/4px-align processing is enabled and changes pixels, materialize the processed export output as right side
    let mut processed_right = false;
    let mut right_entry = Value::Null;
    if ext_clean == "png" && (body.trim_transparent || body.align_multiple_of_4) {
        if let Ok((bytes, changed)) =
            process_png_for_export(&src_path, body.trim_transparent, body.align_multiple_of_4)
        {
            if changed {
                let exp_name = format!("export_{}.png", &token[..12]);
                let exp_rel = format!(".cache/compare/{exp_name}");
                let exp_cache_abs = compare_dir.join(&exp_name);
                fs::write(&exp_cache_abs, &bytes)
                    .map_err(|e| format!("写入处理后预览图失败: {e}"))?;
                right_entry =
                    build_virtual_asset_entry(&plugin_id, &exp_rel, &exp_cache_abs, "png")?;
                processed_right = true;
            }
        }
    }

    prune_compare_cache(&compare_dir, 48);

    Ok(json!({
        "visualSupported": true,
        "workspaceId": body.workspace_id,
        "relPath": body.rel_path,
        "left": left_entry,
        "right": right_entry,
        "processedRight": processed_right,
    }))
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
        "unitySync.prepareCompare" | "prepareCompare" => {
            let body: PrepareCompareParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            handle_prepare_compare(&body)
        }
        "unitySync.renameWithMeta" | "renameWithMeta" => {
            let body: RenameWithMetaParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let sync_cfg = match body.config_override.clone() {
                Some(c) => c,
                None => store.get_config(&body.workspace_id).0,
            };
            let res = execute_rename_with_meta(
                &body.workspace_id,
                &store.backups_dir(),
                &sync_cfg,
                &body.items,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "unitySync.unityBridgeStatus" | "unityBridgeStatus" => {
            let body: UnityBridgeTargetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let status = get_unity_bridge_status(&body.target_root);
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        "unitySync.installUnityBridge" | "installUnityBridge" => {
            let body: UnityBridgeTargetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let res = install_unity_bridge(&body.target_root)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "unitySync.locateInUnity" | "locateInUnity" => {
            let body: LocateInUnityParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let res = locate_in_unity(
                &body.target_root,
                &body.target_abs_path,
                body.focus_window,
                body.refresh,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "unitySync.refreshUnity" | "refreshUnity" => {
            let body: UnityBridgeTargetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let res = refresh_unity_assets(&body.target_root, body.wait_ack.unwrap_or(true))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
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
