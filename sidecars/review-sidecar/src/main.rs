use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sidecar_common::{
    normalize_rel_path, plugin_data_dir, resolve_asset_review_hash, run_jsonrpc_stdio_loop,
    AssetEntry, CollectedEntryItem, ReviewStatus, SidecarResult,
};

mod db;
mod report;

use db::{parse_review_status, BatchReviewItemInput, ReviewEngine};
use report::{generate_html_report, generate_markdown_report, ReportAssetRow};

static LEGACY_MIGRATED: OnceLock<()> = OnceLock::new();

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
    status: Option<String>,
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
    #[serde(default)]
    lint_warnings_by_path: HashMap<String, usize>,
    #[serde(default)]
    ai_verdicts_by_path: HashMap<String, String>,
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

fn handle_method(engine: &ReviewEngine, method: &str, params: Value) -> SidecarResult<Value> {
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
            let mut list = engine.list_reviews(&body.workspace_id)?;
            if let Some(status_raw) = body.status.as_deref().filter(|s| !s.trim().is_empty()) {
                let target = parse_review_status(status_raw)?;
                list.retain(|r| r.status == target);
            }
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        "review.list" | "list" => {
            let body: ReviewListParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let lookup = engine.build_review_lookup(&body.workspace_id)?;

            let mut queue = Vec::with_capacity(body.items.len());
            let mut counts = (0usize, 0usize, 0usize, 0usize, 0usize);
            for item in body.items {
                let rel = normalize_rel_path(&item.asset.asset_ref.rel_path);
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
                    let rel = normalize_rel_path(&it.asset.asset_ref.rel_path);
                    let hash = if it.content_hash.trim().is_empty() {
                        resolve_asset_review_hash(&it.asset)
                    } else {
                        it.content_hash
                    };
                    let rec = lookup.find(&rel, &hash);
                    let lint_warnings = body.lint_warnings_by_path.get(&rel).copied().unwrap_or(0);
                    let ai_verdict = body.ai_verdicts_by_path.get(&rel).cloned();
                    ReportAssetRow {
                        rel_path: rel,
                        change: it.change,
                        status: rec.map(|r| r.status).unwrap_or(ReviewStatus::Pending),
                        size_bytes: it.asset.size_bytes,
                        width: it.asset.width,
                        height: it.asset.height,
                        human_note: rec.map(|r| r.human_note.clone()).unwrap_or_default(),
                        consumer_note: rec.map(|r| r.consumer_note.clone()).unwrap_or_default(),
                        lint_warnings,
                        ai_verdict,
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
        "review.getLegacyConfig" | "getLegacyConfig" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let cfg = engine.get_legacy_workspace_config(&body.workspace_id)?;
            Ok(cfg.unwrap_or(Value::Null))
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

    run_jsonrpc_stdio_loop(|method, params, _locale| handle_method(&engine, method, params));
}
