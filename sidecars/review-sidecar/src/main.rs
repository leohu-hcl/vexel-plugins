use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

mod db;
mod lint;
mod models;
mod report;
mod sync;
mod webhook;

use db::{
    parse_review_status, BatchReviewItemInput, ReviewEngine, WorkspaceReviewConfig,
};
use lint::run_lint_and_governance;
use models::{resolve_asset_review_hash, AssetEntry, CollectedEntryItem, ReviewStatus};
use report::{generate_html_report, generate_markdown_report, ReportAssetRow};
use sync::{execute_sync, preview_sync, ExportSyncConfig, SyncItemInput};
use webhook::{send_webhook, WebhookConfig};

static LEGACY_MIGRATED: OnceLock<()> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewGetParams {
    workspace_id: String,
    rel_path: String,
    #[serde(default)]
    content_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceOnlyParams {
    workspace_id: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewListParams {
    workspace_id: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewSetParams {
    workspace_id: String,
    rel_path: String,
    #[serde(default)]
    content_hash: String,
    status: String,
    human_note: Option<String>,
    consumer_note: Option<String>,
    actor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewBatchSetParams {
    workspace_id: String,
    items: Vec<BatchReviewItemInput>,
    actor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewSetConfigParams {
    workspace_id: String,
    config: WorkspaceReviewConfig,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewLintParams {
    workspace_id: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewReportParams {
    workspace_id: String,
    #[serde(default)]
    workspace_name: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
    format: Option<String>,
    title: Option<String>,
    out_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewSyncParams {
    workspace_id: String,
    #[serde(default)]
    workspace_name: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
    status_filter: Option<String>,
    rel_paths: Option<Vec<String>>,
    config_override: Option<ExportSyncConfig>,
    nine_slice_map: Option<HashMap<String, [u32; 4]>>,
    notify_webhook: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewWebhookParams {
    workspace_id: String,
    config_override: Option<WebhookConfig>,
    title: String,
    markdown: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewQueueItem {
    rel_path: String,
    prev_rel_path: Option<String>,
    change: String,
    content_hash: String,
    asset: AssetEntry,
    old_asset: Option<AssetEntry>,
    status: ReviewStatus,
    human_note: String,
    consumer_note: String,
    actor: String,
    updated_ms: i64,
}

fn plugin_data_dir() -> PathBuf {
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

fn maybe_migrate_legacy(engine: &ReviewEngine, params: &Value) {
    let Some(legacy_str) = params
        .get("legacyReviewDir")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    else {
        return;
    };
    LEGACY_MIGRATED.get_or_init(|| {
        let _ = engine.migrate_from_legacy_dir(Path::new(legacy_str));
    });
}

fn build_sync_inputs(
    engine: &ReviewEngine,
    req: &ReviewSyncParams,
) -> Result<Vec<SyncItemInput>, String> {
    let lookup = engine.build_review_lookup(&req.workspace_id)?;
    let explicit: Option<HashSet<String>> = req.rel_paths.as_ref().map(|v| {
        v.iter()
            .map(|s| s.trim().replace('\\', "/"))
            .filter(|s| !s.is_empty())
            .collect()
    });
    let target_status = match req.status_filter.as_deref() {
        Some(s) if !s.trim().is_empty() => parse_review_status(s)?,
        _ => ReviewStatus::Approved,
    };

    let mut out = Vec::new();
    for entry in &req.items {
        let rel = entry.asset.asset_ref.rel_path.replace('\\', "/");
        let hash = if entry.content_hash.trim().is_empty() {
            resolve_asset_review_hash(&entry.asset)
        } else {
            entry.content_hash.clone()
        };
        let rev_rec = lookup.find(&rel, &hash);
        let include = if let Some(ref set) = explicit {
            set.contains(&rel)
        } else {
            rev_rec.map(|r| r.status == target_status).unwrap_or(false)
        };
        if !include {
            continue;
        }
        let Some(src_path) = entry
            .source_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
        else {
            continue;
        };
        let nine_slice_override = req
            .nine_slice_map
            .as_ref()
            .and_then(|m| m.get(&rel).copied());
        out.push(SyncItemInput {
            rel_path: rel,
            source_path: src_path,
            content_hash: hash,
            human_note: rev_rec.map(|r| r.human_note.clone()).unwrap_or_default(),
            nine_slice_override,
        });
    }
    Ok(out)
}

fn handle_method(engine: &ReviewEngine, method: &str, params: Value) -> Result<Value, String> {
    maybe_migrate_legacy(engine, &params);

    match method {
        "review.ping" | "ping" => {
            let db_path = engine.db_path();
            let db_bytes = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
            Ok(json!({
                "ok": true,
                "name": "vexel-review-sidecar",
                "version": env!("CARGO_PKG_VERSION"),
                "dbPath": db_path.to_string_lossy(),
                "dbBytes": db_bytes,
            }))
        }
        "review.dataVersion" | "dataVersion" => {
            let ver = engine.external_data_version()?;
            Ok(json!({ "dataVersion": ver }))
        }
        "review.get" | "get" => {
            let body: ReviewGetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let rec = engine.get_review_for_asset(
                &body.workspace_id,
                &body.rel_path,
                &body.content_hash,
            )?;
            serde_json::to_value(rec).map_err(|e| e.to_string())
        }
        "review.listRecords" | "listRecords" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let list = engine.list_reviews(&body.workspace_id)?;
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        "review.list" | "list" => {
            let body: ReviewListParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let lookup = engine.build_review_lookup(&body.workspace_id)?;

            let mut queue = Vec::with_capacity(body.items.len());
            let mut counts = (0usize, 0usize, 0usize, 0usize, 0usize);
            for item in body.items {
                let rel = item.asset.asset_ref.rel_path.replace('\\', "/");
                let hash = if item.content_hash.trim().is_empty() {
                    resolve_asset_review_hash(&item.asset)
                } else {
                    item.content_hash
                };
                let rec = lookup.find(&rel, &hash);
                let status = rec.map(|r| r.status).unwrap_or(ReviewStatus::Pending);
                match status {
                    ReviewStatus::Pending => counts.0 += 1,
                    ReviewStatus::Approved => counts.1 += 1,
                    ReviewStatus::Rejected => counts.2 += 1,
                    ReviewStatus::Synced => counts.3 += 1,
                    ReviewStatus::Ignored => counts.4 += 1,
                }
                queue.push(ReviewQueueItem {
                    rel_path: rel,
                    prev_rel_path: item.prev_rel_path,
                    change: item.change,
                    content_hash: hash,
                    asset: item.asset,
                    old_asset: item.old_asset,
                    status,
                    human_note: rec.map(|r| r.human_note.clone()).unwrap_or_default(),
                    consumer_note: rec.map(|r| r.consumer_note.clone()).unwrap_or_default(),
                    actor: rec
                        .map(|r| r.actor.clone())
                        .unwrap_or_else(|| "none".into()),
                    updated_ms: rec.map(|r| r.updated_ms).unwrap_or(0),
                });
            }

            Ok(json!({
                "workspaceId": body.workspace_id,
                "scope": body.scope,
                "stats": {
                    "total": queue.len(),
                    "pending": counts.0,
                    "approved": counts.1,
                    "rejected": counts.2,
                    "synced": counts.3,
                    "ignored": counts.4,
                },
                "items": queue,
            }))
        }
        "review.set" | "set" => {
            let body: ReviewSetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let status = parse_review_status(&body.status)?;
            let rec = engine.set_review_sync(
                &body.workspace_id,
                &body.rel_path,
                &body.content_hash,
                status,
                body.human_note,
                body.consumer_note,
                body.actor.as_deref().unwrap_or("human"),
            )?;
            serde_json::to_value(rec).map_err(|e| e.to_string())
        }
        "review.batchSet" | "batchSet" => {
            let body: ReviewBatchSetParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let list = engine.batch_set_review(
                &body.workspace_id,
                &body.items,
                body.actor.as_deref().unwrap_or("human"),
            )?;
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        "review.getConfig" | "getConfig" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let cfg = engine.get_workspace_config(&body.workspace_id)?;
            serde_json::to_value(cfg).map_err(|e| e.to_string())
        }
        "review.setConfig" | "setConfig" => {
            let body: ReviewSetConfigParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let saved = engine.set_workspace_config(&body.workspace_id, &body.config)?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "review.lint" | "lint" => {
            let body: ReviewLintParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let mut path_by_rel: HashMap<String, PathBuf> = HashMap::with_capacity(body.items.len());
            let mut entries: Vec<AssetEntry> = Vec::with_capacity(body.items.len());
            for it in body.items {
                if let Some(p) = it.source_path.filter(|s| !s.trim().is_empty()) {
                    path_by_rel.insert(it.asset.asset_ref.rel_path.clone(), PathBuf::from(p));
                }
                entries.push(it.asset);
            }
            let cfg = engine.get_workspace_config(&body.workspace_id)?;
            let rep = run_lint_and_governance(
                &body.workspace_id,
                &entries,
                |e| path_by_rel.get(&e.asset_ref.rel_path).cloned(),
                &cfg.lint_rules,
            );
            serde_json::to_value(rep).map_err(|e| e.to_string())
        }
        "review.generateReport" | "generateReport" => {
            let body: ReviewReportParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let lookup = engine.build_review_lookup(&body.workspace_id)?;
            let ws_name = if body.workspace_name.trim().is_empty() {
                body.workspace_id.clone()
            } else {
                body.workspace_name.clone()
            };

            let rows: Vec<ReportAssetRow> = body
                .items
                .into_iter()
                .map(|it| {
                    let rel = it.asset.asset_ref.rel_path.replace('\\', "/");
                    let hash = if it.content_hash.trim().is_empty() {
                        resolve_asset_review_hash(&it.asset)
                    } else {
                        it.content_hash
                    };
                    let rec = lookup.find(&rel, &hash);
                    ReportAssetRow {
                        rel_path: rel,
                        change: it.change,
                        status: rec.map(|r| r.status).unwrap_or(ReviewStatus::Pending),
                        size_bytes: it.asset.size_bytes,
                        width: it.asset.width,
                        height: it.asset.height,
                        human_note: rec.map(|r| r.human_note.clone()).unwrap_or_default(),
                        consumer_note: rec.map(|r| r.consumer_note.clone()).unwrap_or_default(),
                        lint_warnings: 0,
                        ai_verdict: None,
                    }
                })
                .collect();

            let format = body.format.unwrap_or_else(|| "html".into());
            let title = body
                .title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("{ws_name} 美术资产审核报告"));
            let content = if format.eq_ignore_ascii_case("md")
                || format.eq_ignore_ascii_case("markdown")
            {
                generate_markdown_report(&title, &ws_name, &body.scope, &rows)
            } else {
                generate_html_report(&title, &ws_name, &body.scope, &rows)
            };

            let mut saved_path: Option<String> = None;
            if let Some(out_str) = body.out_path.filter(|s| !s.trim().is_empty()) {
                let p = PathBuf::from(out_str);
                engine.write_report_file(&p, &content)?;
                saved_path = Some(p.to_string_lossy().to_string());
            }

            Ok(json!({
                "format": format,
                "title": title,
                "itemCount": rows.len(),
                "savedPath": saved_path,
                "content": content,
            }))
        }
        "review.previewSync" | "previewSync" => {
            let body: ReviewSyncParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let ws_cfg = engine.get_workspace_config(&body.workspace_id)?;
            let sync_cfg = body.config_override.clone().unwrap_or(ws_cfg.export_sync);
            let sync_items = build_sync_inputs(engine, &body)?;
            let preview = preview_sync(&body.workspace_id, &sync_cfg, &sync_items)?;
            serde_json::to_value(preview).map_err(|e| e.to_string())
        }
        "review.executeSync" | "executeSync" => {
            let body: ReviewSyncParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let ws_cfg = engine.get_workspace_config(&body.workspace_id)?;
            let sync_cfg = body.config_override.clone().unwrap_or(ws_cfg.export_sync);
            let sync_items = build_sync_inputs(engine, &body)?;
            let res = execute_sync(&body.workspace_id, &engine.backups_dir(), &sync_cfg, &sync_items)?;
            let _ = engine.record_sync_result(&res);

            if sync_cfg.auto_mark_synced && !res.marked_synced_paths.is_empty() {
                let synced_set: HashSet<&str> = res
                    .marked_synced_paths
                    .iter()
                    .map(|s| s.as_str())
                    .collect();
                let consumer_note = format!("Synced -> {}", res.target_root);
                let batch: Vec<BatchReviewItemInput> = sync_items
                    .iter()
                    .filter(|item| synced_set.contains(item.rel_path.as_str()))
                    .map(|item| BatchReviewItemInput {
                        rel_path: item.rel_path.clone(),
                        content_hash: item.content_hash.clone(),
                        status: ReviewStatus::Synced,
                        human_note: None,
                        consumer_note: Some(consumer_note.clone()),
                    })
                    .collect();
                let _ = engine.batch_set_review(&body.workspace_id, &batch, "sync");
            }

            if body.notify_webhook.unwrap_or(false) && ws_cfg.webhook.enabled {
                let ws_name = if body.workspace_name.trim().is_empty() {
                    body.workspace_id.as_str()
                } else {
                    body.workspace_name.as_str()
                };
                let msg = format!(
                    "- 工作区：**{}**\n- 目标工程：`{}`\n- 新增：{} · 覆盖：{} · 跳过相同：{} · Unity `.meta` 回写：{}",
                    ws_name,
                    res.target_root,
                    res.exported_count,
                    res.overwritten_count,
                    res.skipped_identical_count,
                    res.unity_meta_updated_count
                );
                let _ = send_webhook(
                    &ws_cfg.webhook,
                    &format!("Vexel 资产同步完成 — {ws_name}"),
                    &msg,
                );
            }

            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "review.listSyncLogs" | "listSyncLogs" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let logs = engine.list_sync_logs(&body.workspace_id, body.limit.unwrap_or(20))?;
            serde_json::to_value(logs).map_err(|e| e.to_string())
        }
        "review.sendWebhook" | "sendWebhook" => {
            let body: ReviewWebhookParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let cfg = match body.config_override {
                Some(c) => c,
                None => engine.get_workspace_config(&body.workspace_id)?.webhook,
            };
            let res = send_webhook(&cfg, &body.title, &body.markdown)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "review.deleteWorkspaceData" | "deleteWorkspaceData" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            engine.delete_workspace_data(&body.workspace_id)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(format!("unknown review sidecar method '{method}'")),
    }
}

fn main() {
    let data_dir = plugin_data_dir();
    let engine = match ReviewEngine::open(&data_dir) {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to initialize vexel-review-sidecar: {err}");
            std::process::exit(1);
        }
    };

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut _current_locale =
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
                    _current_locale = loc.to_string();
                }
            }
            continue;
        }

        let resp = match handle_method(&engine, &req.method, req.params) {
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
