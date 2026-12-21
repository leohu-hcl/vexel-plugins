use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use chrono::Utc;
use rusqlite::backup::Backup;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::lint::LintRules;
use crate::models::{ReviewStatus, SidecarResult};
use crate::sync::{ExportSyncConfig, SyncExecutionResult};
use crate::webhook::WebhookConfig;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReviewConfig {
    #[serde(default)]
    pub lint_rules: LintRules,
    #[serde(default)]
    pub export_sync: ExportSyncConfig,
    #[serde(default)]
    pub webhook: WebhookConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRecordView {
    pub workspace_id: String,
    pub rel_path: String,
    pub content_hash: String,
    pub status: ReviewStatus,
    pub human_note: String,
    pub consumer_note: String,
    pub actor: String,
    pub updated_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHistoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub target_root: String,
    pub exported_count: usize,
    pub overwritten_count: usize,
    pub skipped_identical_count: usize,
    pub failed_count: usize,
    pub unity_meta_updated_count: usize,
    pub backup_dir: Option<String>,
    pub created_ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReviewItemInput {
    pub rel_path: String,
    #[serde(default)]
    pub content_hash: String,
    pub status: ReviewStatus,
    pub human_note: Option<String>,
    pub consumer_note: Option<String>,
}

fn status_to_str(status: ReviewStatus) -> &'static str {
    match status {
        ReviewStatus::Pending => "pending",
        ReviewStatus::Approved => "approved",
        ReviewStatus::Rejected => "rejected",
        ReviewStatus::Synced => "synced",
        ReviewStatus::Ignored => "ignored",
    }
}

pub fn parse_review_status(raw: &str) -> SidecarResult<ReviewStatus> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pending" => Ok(ReviewStatus::Pending),
        "approved" | "approve" | "pass" => Ok(ReviewStatus::Approved),
        "rejected" | "reject" | "fail" => Ok(ReviewStatus::Rejected),
        "synced" | "sync" => Ok(ReviewStatus::Synced),
        "ignored" | "ignore" => Ok(ReviewStatus::Ignored),
        other => Err(format!(
            "不支持的审核状态 '{other}'（可选：pending / approved / rejected / synced / ignored）"
        )),
    }
}

fn normalize_rel_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_string()
}

pub struct ReviewEngine {
    root_dir: PathBuf,
    conn: Mutex<Connection>,
}

impl ReviewEngine {
    pub fn open(root_dir: impl Into<PathBuf>) -> SidecarResult<Self> {
        let root_dir = root_dir.into();
        fs::create_dir_all(&root_dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
        fs::create_dir_all(root_dir.join("sync_backups"))
            .map_err(|e| format!("创建备份目录失败: {e}"))?;

        let db_path = root_dir.join("reviews.db");
        let conn = Connection::open(&db_path).map_err(|e| format!("打开 reviews.db 失败: {e}"))?;

        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS reviews (
                workspace_id  TEXT NOT NULL,
                rel_path      TEXT NOT NULL,
                content_hash  TEXT NOT NULL,
                status        TEXT NOT NULL,
                human_note    TEXT NOT NULL DEFAULT '',
                consumer_note TEXT NOT NULL DEFAULT '',
                actor         TEXT NOT NULL DEFAULT 'human',
                updated_ms    INTEGER NOT NULL,
                PRIMARY KEY (workspace_id, rel_path, content_hash)
            );
            CREATE INDEX IF NOT EXISTS idx_reviews_ws_path
                ON reviews(workspace_id, rel_path, updated_ms DESC);

            CREATE TABLE IF NOT EXISTS workspace_review_configs (
                workspace_id  TEXT PRIMARY KEY,
                config_json   TEXT NOT NULL,
                updated_ms    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_logs (
                id                       TEXT PRIMARY KEY,
                workspace_id             TEXT NOT NULL,
                target_root              TEXT NOT NULL,
                exported_count           INTEGER NOT NULL,
                overwritten_count        INTEGER NOT NULL,
                skipped_identical_count  INTEGER NOT NULL,
                failed_count             INTEGER NOT NULL,
                unity_meta_updated_count INTEGER NOT NULL,
                backup_dir               TEXT,
                created_ms               INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sync_logs_ws
                ON sync_logs(workspace_id, created_ms DESC);
            "#,
        )
        .map_err(|e| format!("初始化 reviews.db 表结构失败: {e}"))?;

        Ok(Self {
            root_dir,
            conn: Mutex::new(conn),
        })
    }

    /// One-time lossless migration from legacy Tier 0 `<data_dir>/reviews/reviews.db`
    /// into this plugin's `.data/reviews.db` when the plugin DB is still empty.
    pub fn migrate_from_legacy_dir(&self, legacy_dir: &Path) -> SidecarResult<bool> {
        let marker = self.root_dir.join(".migrated-from-legacy");
        if marker.exists() {
            return Ok(false);
        }
        let legacy_db = legacy_dir.join("reviews.db");
        if !legacy_db.is_file() {
            return Ok(false);
        }
        if let (Ok(a), Ok(b)) = (fs::canonicalize(&legacy_db), fs::canonicalize(self.db_path())) {
            if a == b {
                return Ok(false);
            }
        }

        let mut dst = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;

        let existing_rows: i64 = dst
            .query_row(
                "SELECT (SELECT COUNT(*) FROM reviews) + (SELECT COUNT(*) FROM workspace_review_configs) + (SELECT COUNT(*) FROM sync_logs)",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if existing_rows > 0 {
            let _ = fs::write(&marker, "skipped-non-empty");
            return Ok(false);
        }

        let src = Connection::open(&legacy_db)
            .map_err(|e| format!("打开旧版 reviews.db 失败: {e}"))?;
        let backup = Backup::new(&src, &mut dst)
            .map_err(|e| format!("初始化旧版 reviews.db 迁移失败: {e}"))?;
        backup
            .run_to_completion(100, Duration::from_millis(10), None)
            .map_err(|e| format!("执行旧版 reviews.db 迁移失败: {e}"))?;
        drop(backup);
        drop(src);

        let _ = dst.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");

        let legacy_backups = legacy_dir.join("sync_backups");
        if legacy_backups.is_dir() {
            let _ = copy_dir_recursive(&legacy_backups, &self.backups_dir());
        }
        let _ = fs::write(&marker, format!("migrated-from={}", legacy_dir.display()));
        Ok(true)
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.root_dir.join("sync_backups")
    }

    pub fn db_path(&self) -> PathBuf {
        self.root_dir.join("reviews.db")
    }

    pub fn delete_workspace_data(&self, workspace_id: &str) -> SidecarResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let _ = conn.execute("DELETE FROM reviews WHERE workspace_id = ?1", params![workspace_id]);
        let _ = conn.execute(
            "DELETE FROM workspace_review_configs WHERE workspace_id = ?1",
            params![workspace_id],
        );
        let _ = conn.execute("DELETE FROM sync_logs WHERE workspace_id = ?1", params![workspace_id]);
        Ok(())
    }

    #[allow(dead_code)]
    pub fn db_change_marker(&self) -> SidecarResult<String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let data_ver: i64 = conn
            .query_row("PRAGMA data_version;", [], |r| r.get(0))
            .unwrap_or(0);
        let (rev_cnt, rev_max): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(MAX(updated_ms), 0) FROM reviews",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0));
        let (cfg_cnt, cfg_max): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(MAX(updated_ms), 0) FROM workspace_review_configs",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0));
        Ok(format!("{data_ver}:{rev_cnt}:{rev_max}:{cfg_cnt}:{cfg_max}"))
    }

    pub fn external_data_version(&self) -> SidecarResult<i64> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        conn.query_row("PRAGMA data_version;", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }

    fn get_review_sync(
        &self,
        workspace_id: &str,
        rel_path: &str,
        content_hash: &str,
    ) -> SidecarResult<Option<ReviewRecordView>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let rel = normalize_rel_path(rel_path);

        let exact = if !content_hash.trim().is_empty() {
            conn.query_row(
                r#"
                SELECT workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms
                FROM reviews
                WHERE workspace_id = ?1 AND rel_path = ?2 AND content_hash = ?3
                "#,
                params![workspace_id, rel, content_hash],
                row_to_review_view,
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        };

        if exact.is_some() {
            return Ok(exact);
        }

        let sql = if content_hash.trim().is_empty() {
            r#"
            SELECT workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms
            FROM reviews
            WHERE workspace_id = ?1 AND rel_path = ?2
            ORDER BY updated_ms DESC LIMIT 1
            "#
        } else {
            r#"
            SELECT workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms
            FROM reviews
            WHERE workspace_id = ?1 AND rel_path = ?2 AND content_hash = ''
            ORDER BY updated_ms DESC LIMIT 1
            "#
        };
        conn.query_row(sql, params![workspace_id, rel], row_to_review_view)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_review_for_asset(
        &self,
        workspace_id: &str,
        rel_path: &str,
        content_hash: &str,
    ) -> SidecarResult<Option<ReviewRecordView>> {
        let hash = content_hash.trim();
        if let Some(hit) = self.get_review_sync(workspace_id, rel_path, hash)? {
            return Ok(Some(hit));
        }
        if !hash.is_empty() {
            return self.get_review_sync(workspace_id, rel_path, "");
        }
        Ok(None)
    }

    pub fn set_review_sync(
        &self,
        workspace_id: &str,
        rel_path: &str,
        content_hash: &str,
        status: ReviewStatus,
        human_note: Option<String>,
        consumer_note: Option<String>,
        actor: &str,
    ) -> SidecarResult<ReviewRecordView> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let rel = normalize_rel_path(rel_path);
        let hash = content_hash.trim().to_string();
        let now = Utc::now().timestamp_millis();

        let existing = conn
            .query_row(
                r#"
                SELECT human_note, consumer_note
                FROM reviews
                WHERE workspace_id = ?1 AND rel_path = ?2 AND content_hash = ?3
                "#,
                params![workspace_id, rel, hash],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let (prev_human, prev_consumer) = existing.unwrap_or_default();
        let next_human = human_note.unwrap_or(prev_human);
        let next_consumer = consumer_note.unwrap_or(prev_consumer);

        conn.execute(
            r#"
            INSERT INTO reviews (workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(workspace_id, rel_path, content_hash) DO UPDATE SET
                status = excluded.status,
                human_note = excluded.human_note,
                consumer_note = excluded.consumer_note,
                actor = excluded.actor,
                updated_ms = excluded.updated_ms
            "#,
            params![
                workspace_id,
                rel,
                hash,
                status_to_str(status),
                next_human,
                next_consumer,
                actor,
                now
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(ReviewRecordView {
            workspace_id: workspace_id.to_string(),
            rel_path: rel,
            content_hash: hash,
            status,
            human_note: next_human,
            consumer_note: next_consumer,
            actor: actor.to_string(),
            updated_ms: now,
        })
    }

    pub fn batch_set_review(
        &self,
        workspace_id: &str,
        items: &[BatchReviewItemInput],
        actor: &str,
    ) -> SidecarResult<Vec<ReviewRecordView>> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let now = Utc::now().timestamp_millis();
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启批量审核事务失败: {e}"))?;

        let mut results = Vec::with_capacity(items.len());
        {
            let mut select_stmt = tx
                .prepare_cached(
                    r#"
                    SELECT human_note, consumer_note
                    FROM reviews
                    WHERE workspace_id = ?1 AND rel_path = ?2 AND content_hash = ?3
                    "#,
                )
                .map_err(|e| e.to_string())?;
            let mut upsert_stmt = tx
                .prepare_cached(
                    r#"
                    INSERT INTO reviews (workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                    ON CONFLICT(workspace_id, rel_path, content_hash) DO UPDATE SET
                        status = excluded.status,
                        human_note = excluded.human_note,
                        consumer_note = excluded.consumer_note,
                        actor = excluded.actor,
                        updated_ms = excluded.updated_ms
                    "#,
                )
                .map_err(|e| e.to_string())?;

            for item in items {
                let rel = normalize_rel_path(&item.rel_path);
                let hash = item.content_hash.trim().to_string();
                let existing = select_stmt
                    .query_row(params![workspace_id, rel, hash], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .optional()
                    .map_err(|e| e.to_string())?;

                let (prev_human, prev_consumer) = existing.unwrap_or_default();
                let next_human = item.human_note.clone().unwrap_or(prev_human);
                let next_consumer = item.consumer_note.clone().unwrap_or(prev_consumer);

                upsert_stmt
                    .execute(params![
                        workspace_id,
                        rel,
                        hash,
                        status_to_str(item.status),
                        next_human,
                        next_consumer,
                        actor,
                        now
                    ])
                    .map_err(|e| e.to_string())?;

                results.push(ReviewRecordView {
                    workspace_id: workspace_id.to_string(),
                    rel_path: rel,
                    content_hash: hash,
                    status: item.status,
                    human_note: next_human,
                    consumer_note: next_consumer,
                    actor: actor.to_string(),
                    updated_ms: now,
                });
            }
        }
        tx.commit()
            .map_err(|e| format!("提交批量审核事务失败: {e}"))?;
        Ok(results)
    }

    pub fn list_reviews(&self, workspace_id: &str) -> SidecarResult<Vec<ReviewRecordView>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT workspace_id, rel_path, content_hash, status, human_note, consumer_note, actor, updated_ms
                FROM reviews
                WHERE workspace_id = ?1
                ORDER BY updated_ms DESC, rel_path ASC
                "#,
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![workspace_id], row_to_review_view)
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn build_review_lookup(&self, workspace_id: &str) -> SidecarResult<ReviewLookup> {
        let all = self.list_reviews(workspace_id)?;
        let mut exact: HashMap<(String, String), ReviewRecordView> = HashMap::new();
        let mut latest_by_path: HashMap<String, ReviewRecordView> = HashMap::new();

        for rec in all {
            exact.insert((rec.rel_path.clone(), rec.content_hash.clone()), rec.clone());
            latest_by_path
                .entry(rec.rel_path.clone())
                .and_modify(|cur| {
                    if rec.updated_ms > cur.updated_ms {
                        *cur = rec.clone();
                    }
                })
                .or_insert(rec);
        }
        Ok(ReviewLookup {
            exact,
            latest_by_path,
        })
    }

    pub fn get_workspace_config(&self, workspace_id: &str) -> SidecarResult<WorkspaceReviewConfig> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT config_json FROM workspace_review_configs WHERE workspace_id = ?1",
                params![workspace_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match raw {
            Some(s) => serde_json::from_str(&s)
                .map_err(|e| format!("解析审核配置 JSON 失败: {e}")),
            None => Ok(WorkspaceReviewConfig::default()),
        }
    }

    pub fn set_workspace_config(
        &self,
        workspace_id: &str,
        config: &WorkspaceReviewConfig,
    ) -> SidecarResult<WorkspaceReviewConfig> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let json_str =
            serde_json::to_string(config).map_err(|e| format!("序列化审核配置失败: {e}"))?;
        let now = Utc::now().timestamp_millis();

        conn.execute(
            r#"
            INSERT INTO workspace_review_configs (workspace_id, config_json, updated_ms)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(workspace_id) DO UPDATE SET
                config_json = excluded.config_json,
                updated_ms = excluded.updated_ms
            "#,
            params![workspace_id, json_str, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(config.clone())
    }

    pub fn record_sync_result(&self, res: &SyncExecutionResult) -> SidecarResult<SyncHistoryEntry> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp_millis();

        conn.execute(
            r#"
            INSERT INTO sync_logs (
                id, workspace_id, target_root, exported_count, overwritten_count,
                skipped_identical_count, failed_count, unity_meta_updated_count, backup_dir, created_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
            params![
                id,
                res.workspace_id,
                res.target_root,
                res.exported_count as i64,
                res.overwritten_count as i64,
                res.skipped_identical_count as i64,
                res.failed_count as i64,
                res.unity_meta_updated_count as i64,
                res.backup_dir,
                now
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(SyncHistoryEntry {
            id,
            workspace_id: res.workspace_id.clone(),
            target_root: res.target_root.clone(),
            exported_count: res.exported_count,
            overwritten_count: res.overwritten_count,
            skipped_identical_count: res.skipped_identical_count,
            failed_count: res.failed_count,
            unity_meta_updated_count: res.unity_meta_updated_count,
            backup_dir: res.backup_dir.clone(),
            created_ms: now,
        })
    }

    pub fn list_sync_logs(
        &self,
        workspace_id: &str,
        limit: usize,
    ) -> SidecarResult<Vec<SyncHistoryEntry>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "reviews db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, workspace_id, target_root, exported_count, overwritten_count,
                       skipped_identical_count, failed_count, unity_meta_updated_count, backup_dir, created_ms
                FROM sync_logs
                WHERE workspace_id = ?1
                ORDER BY created_ms DESC
                LIMIT ?2
                "#,
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![workspace_id, limit.max(1) as i64], |r| {
                Ok(SyncHistoryEntry {
                    id: r.get(0)?,
                    workspace_id: r.get(1)?,
                    target_root: r.get(2)?,
                    exported_count: r.get::<_, i64>(3)? as usize,
                    overwritten_count: r.get::<_, i64>(4)? as usize,
                    skipped_identical_count: r.get::<_, i64>(5)? as usize,
                    failed_count: r.get::<_, i64>(6)? as usize,
                    unity_meta_updated_count: r.get::<_, i64>(7)? as usize,
                    backup_dir: r.get(8)?,
                    created_ms: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn write_report_file(&self, out_path: &Path, content: &str) -> SidecarResult<PathBuf> {
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建报告输出目录失败: {e}"))?;
        }
        fs::write(out_path, content).map_err(|e| format!("写入报告文件失败: {e}"))?;
        Ok(out_path.to_path_buf())
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let dst_p = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_p)?;
        } else if ty.is_file() && !dst_p.exists() {
            let _ = fs::copy(entry.path(), dst_p);
        }
    }
    Ok(())
}

use std::io;

pub struct ReviewLookup {
    exact: HashMap<(String, String), ReviewRecordView>,
    latest_by_path: HashMap<String, ReviewRecordView>,
}

impl ReviewLookup {
    pub fn find(&self, rel_path: &str, content_hash: &str) -> Option<&ReviewRecordView> {
        let rel = normalize_rel_path(rel_path);
        if !content_hash.is_empty() {
            if let Some(hit) = self.exact.get(&(rel.clone(), content_hash.to_string())) {
                return Some(hit);
            }
            if let Some(wild) = self.exact.get(&(rel.clone(), String::new())) {
                return Some(wild);
            }
        }
        self.latest_by_path.get(&rel)
    }
}

fn row_to_review_view(r: &rusqlite::Row<'_>) -> rusqlite::Result<ReviewRecordView> {
    let status_str: String = r.get(3)?;
    let status = parse_review_status(&status_str).unwrap_or(ReviewStatus::Pending);
    Ok(ReviewRecordView {
        workspace_id: r.get(0)?,
        rel_path: r.get(1)?,
        content_hash: r.get(2)?,
        status,
        human_note: r.get(4)?,
        consumer_note: r.get(5)?,
        actor: r.get(6)?,
        updated_ms: r.get(7)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lint::run_lint_and_governance;
    use crate::models::{AssetEntry, AssetKind, AssetLocator, AssetRef};
    use crate::report::{generate_html_report, generate_markdown_report, ReportAssetRow};
    use crate::sync::{
        execute_sync, parse_nine_slice_from_note, PathMappingRule, SyncItemInput,
    };
    use crate::webhook::{build_webhook_payload, WebhookKind};
    use image::{GenericImageView, Rgba, RgbaImage};

    fn make_temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("vexel_review_sidecar_test_{name}_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn review_crud_legacy_migration_and_wal_version() {
        let legacy = make_temp_dir("legacy");
        let target = make_temp_dir("target");

        let old_engine = ReviewEngine::open(&legacy).unwrap();
        old_engine
            .set_review_sync(
                "ws_1",
                "ui/btn.png",
                "sha_aaa",
                ReviewStatus::Approved,
                Some("legacy note".into()),
                None,
                "human",
            )
            .unwrap();
        drop(old_engine);

        let new_engine = ReviewEngine::open(&target).unwrap();
        assert!(new_engine.migrate_from_legacy_dir(&legacy).unwrap());
        let migrated = new_engine
            .get_review_for_asset("ws_1", "ui/btn.png", "sha_aaa")
            .unwrap()
            .expect("migrated record should exist");
        assert_eq!(migrated.status, ReviewStatus::Approved);
        assert_eq!(migrated.human_note, "legacy note");

        let v0 = new_engine.external_data_version().unwrap();
        let cli_conn = ReviewEngine::open(&target).unwrap();
        cli_conn
            .set_review_sync(
                "ws_1",
                "ui/btn.png",
                "sha_aaa",
                ReviewStatus::Synced,
                None,
                Some("cli".into()),
                "cli",
            )
            .unwrap();
        let v1 = new_engine.external_data_version().unwrap();
        assert_ne!(v0, v1);

        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&target);
    }

    #[test]
    fn lint_sync_report_and_webhook_end_to_end() {
        let dir = make_temp_dir("e2e");
        let src_dir = dir.join("src");
        let dst_dir = dir.join("unity");
        let bak_dir = dir.join("backups");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(dst_dir.join("Assets/UI")).unwrap();

        let src_png = src_dir.join("btn.png");
        let mut rgba = RgbaImage::from_pixel(14, 14, Rgba([0, 0, 0, 0]));
        for y in 4..9 {
            for x in 4..9 {
                rgba.put_pixel(x, y, Rgba([60, 130, 246, 255]));
            }
        }
        rgba.save(&src_png).unwrap();

        let entry = AssetEntry {
            asset_ref: AssetRef {
                workspace_id: "ws1".into(),
                rel_path: "UI/测试 按钮.png".into(),
                revision_id: None,
                content_hash: Some("h1".into()),
                locator: AssetLocator::Disk {
                    abs_path: src_png.to_string_lossy().to_string(),
                },
            },
            kind: AssetKind::Image,
            mime_type: "image/png".into(),
            size_bytes: 512,
            modified_ms: 1000,
            width: Some(14),
            height: Some(14),
            metadata_only: false,
            extra: Default::default(),
        };
        let rep = run_lint_and_governance(
            "ws1",
            &[entry],
            |_| Some(src_png.clone()),
            &LintRules {
                require_multiple_of_4: true,
                max_transparent_margin_pct: 50,
                ..LintRules::default()
            },
        );
        let codes: Vec<&str> = rep.issues.iter().map(|i| i.rule_code.as_str()).collect();
        assert!(codes.contains(&"FILENAME_NON_ASCII"));
        assert!(codes.contains(&"NOT_MULTIPLE_OF_4"));
        assert!(codes.contains(&"EXCESSIVE_TRANSPARENT_MARGIN"));

        let target_meta = dst_dir.join("Assets/UI/btn.png.meta");
        fs::write(
            &target_meta,
            "fileFormatVersion: 2\nguid: abcdef\nTextureImporter:\n  spriteBorder: {x: 0, y: 0, z: 0, w: 0}\n",
        )
        .unwrap();
        let cfg = ExportSyncConfig {
            target_root: dst_dir.to_string_lossy().to_string(),
            mappings: vec![PathMappingRule {
                source_prefix: "ui".into(),
                target_prefix: "Assets/UI".into(),
            }],
            trim_transparent: true,
            align_multiple_of_4: true,
            write_unity_meta: true,
            backup_before_overwrite: true,
            auto_mark_synced: true,
            flat: false,
        };
        let sync_res = execute_sync(
            "ws1",
            &bak_dir,
            &cfg,
            &[SyncItemInput {
                rel_path: "ui/btn.png".into(),
                source_path: src_png.clone(),
                content_hash: "h1".into(),
                human_note: "[9-Slice Unity L=10 B=12 R=14 T=16]".into(),
                nine_slice_override: None,
            }],
        )
        .unwrap();
        assert_eq!(sync_res.exported_count, 1);
        assert_eq!(sync_res.unity_meta_updated_count, 1);
        assert_eq!(
            image::open(dst_dir.join("Assets/UI/btn.png"))
                .unwrap()
                .dimensions(),
            (8, 8)
        );
        assert!(fs::read_to_string(&target_meta)
            .unwrap()
            .contains("spriteBorder: {x: 10, y: 12, z: 14, w: 16}"));
        assert_eq!(
            parse_nine_slice_from_note("[9-Slice Unity L=1 B=2 R=3 T=4]"),
            Some([1, 2, 3, 4])
        );

        let rows = vec![ReportAssetRow {
            rel_path: "ui/btn.png".into(),
            change: "modified".into(),
            status: ReviewStatus::Rejected,
            size_bytes: 512,
            width: Some(14),
            height: Some(14),
            human_note: "锯齿".into(),
            consumer_note: String::new(),
            lint_warnings: 1,
            ai_verdict: None,
        }];
        let md = generate_markdown_report("报告", "WS", "live", &rows);
        assert!(md.contains("ui/btn.png"));
        let html = generate_html_report("报告", "WS", "live", &rows);
        assert!(html.contains("pill-rejected"));
        let wh = build_webhook_payload(WebhookKind::Feishu, "同步", &md);
        assert_eq!(wh["msg_type"], "interactive");

        let _ = fs::remove_dir_all(&dir);
    }
}
