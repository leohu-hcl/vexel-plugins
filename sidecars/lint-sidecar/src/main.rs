use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{json, Value};
use sidecar_common::{
    plugin_data_dir, run_jsonrpc_stdio_loop, AssetEntry, CollectedEntryItem, SidecarResult,
};

mod lint;

use lint::{check_single_asset, run_lint_and_governance, LintRules};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceOnlyParams {
    workspace_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetRulesParams {
    workspace_id: String,
    rules: LintRules,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunLintParams {
    workspace_id: String,
    #[serde(default)]
    items: Vec<CollectedEntryItem>,
    #[serde(default)]
    rules_override: Option<LintRules>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckSingleParams {
    workspace_id: String,
    item: CollectedEntryItem,
    #[serde(default)]
    rules_override: Option<LintRules>,
}

struct RulesStore {
    rules_path: PathBuf,
}

impl RulesStore {
    fn open(data_dir: PathBuf) -> SidecarResult<Self> {
        fs::create_dir_all(&data_dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
        Ok(Self {
            rules_path: data_dir.join("rules.json"),
        })
    }

    fn load_map(&self) -> HashMap<String, LintRules> {
        let Ok(raw) = fs::read_to_string(&self.rules_path) else {
            return HashMap::new();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    fn save_map(&self, map: &HashMap<String, LintRules>) -> SidecarResult<()> {
        let content =
            serde_json::to_string_pretty(map).map_err(|e| format!("序列化体检规则失败: {e}"))?;
        let tmp = self.rules_path.with_extension("json.tmp");
        fs::write(&tmp, content).map_err(|e| format!("写入临时规则文件失败: {e}"))?;
        fs::rename(&tmp, &self.rules_path).map_err(|e| format!("保存体检规则失败: {e}"))?;
        Ok(())
    }

    fn get_rules(&self, workspace_id: &str) -> (LintRules, bool) {
        let map = self.load_map();
        match map.get(workspace_id) {
            Some(r) => (r.clone(), true),
            None => (LintRules::default(), false),
        }
    }

    fn set_rules(&self, workspace_id: &str, rules: &LintRules) -> SidecarResult<LintRules> {
        let mut map = self.load_map();
        map.insert(workspace_id.to_string(), rules.clone());
        self.save_map(&map)?;
        Ok(rules.clone())
    }

    fn delete_workspace(&self, workspace_id: &str) -> SidecarResult<()> {
        let mut map = self.load_map();
        if map.remove(workspace_id).is_some() {
            self.save_map(&map)?;
        }
        Ok(())
    }
}

fn handle_method(store: &RulesStore, method: &str, params: Value) -> SidecarResult<Value> {
    match method {
        "lint.ping" | "ping" => {
            let bytes = fs::metadata(&store.rules_path).map(|m| m.len()).unwrap_or(0);
            Ok(json!({
                "ok": true,
                "name": "vexel-lint-sidecar",
                "version": env!("CARGO_PKG_VERSION"),
                "rulesPath": store.rules_path.to_string_lossy(),
                "rulesBytes": bytes,
            }))
        }
        "lint.getRules" | "getRules" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let (rules, configured) = store.get_rules(&body.workspace_id);
            Ok(json!({
                "rules": rules,
                "configured": configured,
            }))
        }
        "lint.setRules" | "setRules" => {
            let body: SetRulesParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let saved = store.set_rules(&body.workspace_id, &body.rules)?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "lint.run" | "run" => {
            let body: RunLintParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let mut path_by_rel: HashMap<String, PathBuf> = HashMap::with_capacity(body.items.len());
            let mut entries: Vec<AssetEntry> = Vec::with_capacity(body.items.len());
            for it in body.items {
                if let Some(p) = it.source_path.filter(|s| !s.trim().is_empty()) {
                    path_by_rel.insert(it.asset.asset_ref.rel_path.clone(), PathBuf::from(p));
                }
                entries.push(it.asset);
            }
            let rules = match body.rules_override {
                Some(r) => r,
                None => store.get_rules(&body.workspace_id).0,
            };
            let rep = run_lint_and_governance(
                &body.workspace_id,
                &entries,
                |e| path_by_rel.get(&e.asset_ref.rel_path).cloned(),
                &rules,
            );
            serde_json::to_value(rep).map_err(|e| e.to_string())
        }
        "lint.checkSingle" | "checkSingle" => {
            let body: CheckSingleParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let rules = match body.rules_override {
                Some(r) => r,
                None => store.get_rules(&body.workspace_id).0,
            };
            let disk_path = body
                .item
                .source_path
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from);
            let (skipped, issues) = check_single_asset(&body.item.asset, disk_path, &rules);
            Ok(json!({
                "skipped": skipped,
                "issues": issues,
                "rules": rules,
            }))
        }
        "lint.deleteWorkspaceData" | "deleteWorkspaceData" => {
            let body: WorkspaceOnlyParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            store.delete_workspace(&body.workspace_id)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(format!("unknown lint sidecar method '{method}'")),
    }
}

fn main() {
    let store = match RulesStore::open(plugin_data_dir()) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("failed to initialize vexel-lint-sidecar: {err}");
            std::process::exit(1);
        }
    };

    run_jsonrpc_stdio_loop(|method, params, _locale| handle_method(&store, method, params));
}
