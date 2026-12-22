use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Value};

mod engine;

use engine::{
    download_ocr_models, inspect_ocr_status, recognize_image_file_with_ext, OcrConfig,
    OcrModelVariant,
};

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
struct OcrStatusParams {
    #[serde(default)]
    variant: OcrModelVariant,
    #[serde(default)]
    models_dir: String,
    #[serde(default)]
    legacy_models_dir: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OcrDownloadParams {
    #[serde(default)]
    variant: OcrModelVariant,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    models_dir: String,
    #[serde(default)]
    legacy_models_dir: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OcrRecognizeParams {
    file_path: String,
    #[serde(default)]
    ext_hint: String,
    #[serde(default)]
    variant: OcrModelVariant,
    min_confidence: Option<f32>,
    #[serde(default)]
    models_dir: String,
    #[serde(default)]
    legacy_models_dir: String,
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

/// Resolves effective models root: explicit `modelsDir` > ready legacy `Vexel-Data/models/pp-ocrv5`
/// > plugin `.data/models/pp-ocrv5`.
fn resolve_effective_models_dir(
    data_dir: &Path,
    variant: OcrModelVariant,
    explicit_dir: &str,
    legacy_dir: &str,
) -> String {
    let explicit = explicit_dir.trim();
    if !explicit.is_empty() {
        return explicit.to_string();
    }
    let legacy = legacy_dir.trim();
    if !legacy.is_empty() {
        let legacy_cfg = OcrConfig {
            variant,
            models_dir: legacy.to_string(),
            ..OcrConfig::default()
        };
        if let Ok(st) = inspect_ocr_status(data_dir, &legacy_cfg) {
            if st.ready || st.files.iter().any(|f| f.exists) {
                return legacy.to_string();
            }
        }
    }
    String::new()
}

fn handle_method(data_dir: &Path, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "ocr.ping" | "ping" => Ok(json!({
            "ok": true,
            "name": "vexel-ocr-sidecar",
            "version": env!("CARGO_PKG_VERSION"),
            "dataDir": data_dir.to_string_lossy(),
        })),
        "ocr.status" | "status" => {
            let p: OcrStatusParams = if params.is_null() {
                OcrStatusParams {
                    variant: OcrModelVariant::Mobile,
                    models_dir: String::new(),
                    legacy_models_dir: String::new(),
                }
            } else {
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?
            };
            let models_dir =
                resolve_effective_models_dir(data_dir, p.variant, &p.models_dir, &p.legacy_models_dir);
            let cfg = OcrConfig {
                variant: p.variant,
                models_dir,
                ..OcrConfig::default()
            };
            let st = inspect_ocr_status(data_dir, &cfg)?;
            serde_json::to_value(st).map_err(|e| e.to_string())
        }
        "ocr.downloadModels" | "downloadModels" => {
            let p: OcrDownloadParams = if params.is_null() {
                OcrDownloadParams {
                    variant: OcrModelVariant::Mobile,
                    force: false,
                    models_dir: String::new(),
                    legacy_models_dir: String::new(),
                }
            } else {
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?
            };
            let models_dir =
                resolve_effective_models_dir(data_dir, p.variant, &p.models_dir, &p.legacy_models_dir);
            let cfg = OcrConfig {
                variant: p.variant,
                models_dir,
                ..OcrConfig::default()
            };
            let st = download_ocr_models(data_dir, &cfg, p.force)?;
            serde_json::to_value(st).map_err(|e| e.to_string())
        }
        "ocr.recognize" | "recognize" => {
            let p: OcrRecognizeParams =
                serde_json::from_value(params).map_err(|e| format!("参数解析失败: {e}"))?;
            let models_dir =
                resolve_effective_models_dir(data_dir, p.variant, &p.models_dir, &p.legacy_models_dir);
            let mut cfg = OcrConfig {
                variant: p.variant,
                models_dir,
                ..OcrConfig::default()
            };
            if let Some(mc) = p.min_confidence {
                cfg.min_confidence = mc;
            }
            let res =
                recognize_image_file_with_ext(data_dir, Path::new(&p.file_path), &p.ext_hint, &cfg)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        _ => Err(format!("unknown OCR sidecar method '{method}'")),
    }
}

fn main() {
    let data_dir = plugin_data_dir();
    let _ = std::fs::create_dir_all(&data_dir);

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

        let resp = match handle_method(&data_dir, &req.method, req.params) {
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
