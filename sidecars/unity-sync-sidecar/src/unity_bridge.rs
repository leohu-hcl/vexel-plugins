use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sidecar_common::SidecarResult;
use uuid::Uuid;

pub const LATEST_BRIDGE_VERSION: u32 = 1;

const BRIDGE_SCRIPT_REL: &str = "Assets/Editor/VexelUnityBridge.cs";

pub const VEXEL_UNITY_BRIDGE_CS: &str = r#"// VEXEL_BRIDGE_VERSION=1
// Installed by Vexel (vexel.export.unity).
// Enables one-click asset locate/ping and AssetDatabase.Refresh from Vexel via Library/VexelBridge/ (zero network ports).
#if UNITY_EDITOR
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace Vexel.UnityBridge
{
    [InitializeOnLoad]
    internal static class VexelUnityBridge
    {
        private const int BridgeVersion = 1;
        private const double PollIntervalSec = 0.12;
        private const double HeartbeatIntervalSec = 4.0;

        private static string _projectRoot;
        private static string _bridgeDir;
        private static string _commandPath;
        private static string _ackPath;
        private static string _heartbeatPath;

        private static double _lastPollTime;
        private static double _lastHeartbeatTime;

        [Serializable]
        private class BridgeCommand
        {
            public string id;
            public string action;
            public string assetPath;
            public bool refresh;
        }

        [Serializable]
        private class BridgeAck
        {
            public string id;
            public bool ok;
            public string assetPath;
            public string message;
            public long handledAtMs;
        }

        [Serializable]
        private class BridgeHeartbeat
        {
            public int bridgeVersion;
            public int pid;
            public string projectPath;
            public string unityVersion;
            public long updatedAtMs;
        }

        static VexelUnityBridge()
        {
            try
            {
                _projectRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
                _bridgeDir = Path.Combine(_projectRoot, "Library", "VexelBridge");
                _commandPath = Path.Combine(_bridgeDir, "command.json");
                _ackPath = Path.Combine(_bridgeDir, "ack.json");
                _heartbeatPath = Path.Combine(_bridgeDir, "heartbeat.json");

                EditorApplication.update -= OnEditorUpdate;
                EditorApplication.update += OnEditorUpdate;
                EditorApplication.quitting -= OnEditorQuitting;
                EditorApplication.quitting += OnEditorQuitting;

                EditorApplication.delayCall += () =>
                {
                    WriteHeartbeat();
                    TryProcessPendingCommand();
                };
            }
            catch
            {
                // Never block Editor initialization
            }
        }

        private static void OnEditorUpdate()
        {
            double now = EditorApplication.timeSinceStartup;
            if (now - _lastPollTime >= PollIntervalSec)
            {
                _lastPollTime = now;
                TryProcessPendingCommand();
            }
            if (now - _lastHeartbeatTime >= HeartbeatIntervalSec)
            {
                _lastHeartbeatTime = now;
                WriteHeartbeat();
            }
        }

        private static void OnEditorQuitting()
        {
            try
            {
                if (!string.IsNullOrEmpty(_heartbeatPath) && File.Exists(_heartbeatPath))
                {
                    File.Delete(_heartbeatPath);
                }
            }
            catch
            {
                // Best-effort cleanup
            }
        }

        private static void WriteHeartbeat()
        {
            if (string.IsNullOrEmpty(_bridgeDir)) return;
            try
            {
                Directory.CreateDirectory(_bridgeDir);
                var hb = new BridgeHeartbeat
                {
                    bridgeVersion = BridgeVersion,
                    pid = Process.GetCurrentProcess().Id,
                    projectPath = _projectRoot ?? "",
                    unityVersion = Application.unityVersion ?? "",
                    updatedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                };
                WriteFileAtomic(_heartbeatPath, JsonUtility.ToJson(hb));
            }
            catch
            {
                // Ignore transient I/O errors during domain reload
            }
        }

        private static void TryProcessPendingCommand()
        {
            if (string.IsNullOrEmpty(_commandPath) || !File.Exists(_commandPath)) return;

            string raw;
            try
            {
                raw = File.ReadAllText(_commandPath, Encoding.UTF8);
                File.Delete(_commandPath);
            }
            catch
            {
                // Writer may still be replacing file; retry on next tick
                return;
            }

            if (string.IsNullOrWhiteSpace(raw)) return;

            BridgeCommand cmd;
            try
            {
                cmd = JsonUtility.FromJson<BridgeCommand>(raw);
            }
            catch (Exception ex)
            {
                WriteAck("", false, "", "Invalid command JSON: " + ex.Message);
                return;
            }

            if (cmd == null) return;
            string reqId = cmd.id ?? "";
            string action = (cmd.action ?? "").Trim().ToLowerInvariant();

            try
            {
                if (action == "locate")
                {
                    HandleLocate(reqId, cmd.assetPath ?? "", cmd.refresh);
                }
                else if (action == "refresh")
                {
                    AssetDatabase.Refresh();
                    WriteAck(reqId, true, "", "AssetDatabase refreshed");
                }
                else if (action == "ping")
                {
                    WriteHeartbeat();
                    WriteAck(reqId, true, "", "pong");
                }
                else
                {
                    WriteAck(reqId, false, cmd.assetPath ?? "", "Unknown action: " + action);
                }
            }
            catch (Exception ex)
            {
                WriteAck(reqId, false, cmd.assetPath ?? "", ex.Message);
            }
        }

        private static void HandleLocate(string reqId, string assetPath, bool refresh)
        {
            string normalized = assetPath.Replace('\\', '/').Trim();
            if (string.IsNullOrEmpty(normalized))
            {
                WriteAck(reqId, false, "", "Empty assetPath");
                return;
            }

            if (refresh)
            {
                AssetDatabase.ImportAsset(normalized, ImportAssetOptions.ForceUpdate);
            }

            UnityEngine.Object asset = AssetDatabase.LoadMainAssetAtPath(normalized);
            if (asset == null)
            {
                // File may have been newly written or renamed on disk
                AssetDatabase.Refresh();
                asset = AssetDatabase.LoadMainAssetAtPath(normalized);
            }

            if (asset == null)
            {
                WriteAck(reqId, false, normalized, "Asset not found in Unity AssetDatabase: " + normalized);
                return;
            }

            EditorUtility.FocusProjectWindow();
            Selection.activeObject = asset;
            EditorGUIUtility.PingObject(asset);

            UnityEngine.Object captured = asset;
            EditorApplication.delayCall += () =>
            {
                if (captured != null)
                {
                    EditorUtility.FocusProjectWindow();
                    Selection.activeObject = captured;
                    EditorGUIUtility.PingObject(captured);
                }
            };

            WriteAck(reqId, true, normalized, "Located in Unity Project window");
        }

        private static void WriteAck(string id, bool ok, string assetPath, string message)
        {
            if (string.IsNullOrEmpty(_bridgeDir)) return;
            try
            {
                Directory.CreateDirectory(_bridgeDir);
                var ack = new BridgeAck
                {
                    id = id ?? "",
                    ok = ok,
                    assetPath = assetPath ?? "",
                    message = message ?? "",
                    handledAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                };
                WriteFileAtomic(_ackPath, JsonUtility.ToJson(ack));
            }
            catch
            {
                // Best-effort ack write
            }
        }

        private static void WriteFileAtomic(string destPath, string content)
        {
            string tmpPath = destPath + "." + Guid.NewGuid().ToString("N").Substring(0, 8) + ".tmp";
            File.WriteAllText(tmpPath, content, new UTF8Encoding(false));
            if (File.Exists(destPath))
            {
                try
                {
                    File.Replace(tmpPath, destPath, null);
                    return;
                }
                catch
                {
                    File.Delete(destPath);
                }
            }
            File.Move(tmpPath, destPath);
        }
    }
}
#endif
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnityBridgeStatus {
    pub is_unity_project: bool,
    pub project_root: Option<String>,
    pub bridge_script_path: Option<String>,
    pub bridge_installed: bool,
    pub bridge_version: Option<u32>,
    pub latest_bridge_version: u32,
    pub needs_update: bool,
    pub unity_open: bool,
    pub bridge_alive: bool,
    pub unity_pid: Option<u32>,
    pub unity_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallUnityBridgeResult {
    pub installed: bool,
    pub script_path: String,
    pub refresh_triggered: bool,
    pub status: UnityBridgeStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnityLocateResult {
    pub ok: bool,
    /// `"ok"` | `"not_unity_project"` | `"outside_assets"` | `"bridge_not_installed"`
    /// | `"unity_not_running"` | `"asset_not_found"` | `"timeout_or_compiling"`
    pub code: String,
    pub asset_path: Option<String>,
    pub message: String,
    pub focused_window: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnityRefreshResult {
    pub ok: bool,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeCommandPayload {
    id: String,
    action: String,
    asset_path: String,
    refresh: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeAckPayload {
    #[serde(default)]
    id: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    asset_path: String,
    #[serde(default)]
    message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeHeartbeatPayload {
    #[serde(default)]
    pid: u32,
    #[serde(default)]
    unity_version: String,
    #[serde(default)]
    updated_at_ms: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn norm_slash(p: &Path) -> String {
    let raw = p.to_string_lossy().replace('\\', "/");
    let stripped = raw.strip_prefix("//?/").unwrap_or(&raw);
    stripped.trim_end_matches('/').to_string()
}

/// Walk up from `start` to find the nearest ancestor containing both `Assets/` and `ProjectSettings/`.
pub fn find_unity_project_root(start: &Path) -> Option<PathBuf> {
    let trimmed = start.to_string_lossy();
    if trimmed.trim().is_empty() {
        return None;
    }
    let mut cur = if start.is_file() {
        start.parent()?.to_path_buf()
    } else {
        start.to_path_buf()
    };
    for _ in 0..16 {
        if cur.join("Assets").is_dir() && cur.join("ProjectSettings").is_dir() {
            return Some(cur);
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p.to_path_buf(),
            _ => break,
        }
    }
    None
}

/// Convert an absolute path inside `<project_root>/Assets/...` to Unity's `Assets/...` asset path.
pub fn to_unity_asset_path(project_root: &Path, target_abs: &Path) -> Option<String> {
    let assets_dir = project_root.join("Assets");
    let assets_norm = norm_slash(&assets_dir);
    let target_norm = norm_slash(target_abs);

    if cfg!(windows) {
        let a_low = assets_norm.to_ascii_lowercase();
        let t_low = target_norm.to_ascii_lowercase();
        if t_low == a_low {
            return Some("Assets".to_string());
        }
        let prefix = format!("{a_low}/");
        if t_low.starts_with(&prefix) {
            let suffix = &target_norm[assets_norm.len() + 1..];
            if !suffix.is_empty() {
                return Some(format!("Assets/{suffix}"));
            }
        }
        None
    } else {
        if target_norm == assets_norm {
            return Some("Assets".to_string());
        }
        let prefix = format!("{assets_norm}/");
        target_norm
            .strip_prefix(&prefix)
            .filter(|s| !s.is_empty())
            .map(|suffix| format!("Assets/{suffix}"))
    }
}

fn bridge_dir(project_root: &Path) -> PathBuf {
    project_root.join("Library").join("VexelBridge")
}

fn bridge_script_path(project_root: &Path) -> PathBuf {
    project_root.join("Assets").join("Editor").join("VexelUnityBridge.cs")
}

fn parse_bridge_script_version(script_path: &Path) -> Option<u32> {
    let content = fs::read_to_string(script_path).ok()?;
    for line in content.lines().take(5) {
        if let Some(rest) = line.trim().strip_prefix("// VEXEL_BRIDGE_VERSION=") {
            if let Ok(v) = rest.trim().parse::<u32>() {
                return Some(v);
            }
        }
    }
    Some(0)
}

fn read_heartbeat(project_root: &Path) -> Option<BridgeHeartbeatPayload> {
    let hb_path = bridge_dir(project_root).join("heartbeat.json");
    let raw = fs::read_to_string(hb_path).ok()?;
    serde_json::from_str::<BridgeHeartbeatPayload>(&raw).ok()
}

fn write_file_atomic(dest: &Path, content: &str) -> SidecarResult<()> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let token = Uuid::new_v4().simple().to_string();
    let tmp = dest.with_file_name(format!(
        "{}.{}.tmp",
        dest.file_name().and_then(|s| s.to_str()).unwrap_or("vexel"),
        &token[..8]
    ));
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写入桥接临时文件失败: {e}"))?;
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|e| format!("替换桥接文件失败: {e}"))?;
    Ok(())
}

pub fn get_unity_bridge_status(target_root: &str) -> UnityBridgeStatus {
    let Some(project_root) = find_unity_project_root(Path::new(target_root.trim())) else {
        return UnityBridgeStatus {
            is_unity_project: false,
            project_root: None,
            bridge_script_path: None,
            bridge_installed: false,
            bridge_version: None,
            latest_bridge_version: LATEST_BRIDGE_VERSION,
            needs_update: false,
            unity_open: false,
            bridge_alive: false,
            unity_pid: None,
            unity_version: None,
        };
    };

    let script_path = bridge_script_path(&project_root);
    let bridge_installed = script_path.is_file();
    let bridge_version = if bridge_installed {
        parse_bridge_script_version(&script_path)
    } else {
        None
    };
    let needs_update = bridge_installed && bridge_version.unwrap_or(0) < LATEST_BRIDGE_VERSION;

    let lockfile_exists = project_root.join("Temp").join("UnityLockfile").exists();
    let hb = read_heartbeat(&project_root);

    let (bridge_alive, unity_pid, unity_version) = match hb {
        Some(h) => {
            let pid_opt = if h.pid > 0 { Some(h.pid) } else { None };
            let pid_ok = pid_opt.map(is_pid_alive).unwrap_or(false);
            let fresh = (now_ms() - h.updated_at_ms).abs() <= 20_000;
            let alive = bridge_installed && (pid_ok || (lockfile_exists && fresh));
            let ver = if h.unity_version.trim().is_empty() {
                None
            } else {
                Some(h.unity_version)
            };
            (alive, if pid_ok { pid_opt } else { None }, ver)
        }
        None => (false, None, None),
    };

    let unity_open = lockfile_exists || bridge_alive;

    UnityBridgeStatus {
        is_unity_project: true,
        project_root: Some(project_root.to_string_lossy().to_string()),
        bridge_script_path: Some(script_path.to_string_lossy().to_string()),
        bridge_installed,
        bridge_version,
        latest_bridge_version: LATEST_BRIDGE_VERSION,
        needs_update,
        unity_open,
        bridge_alive,
        unity_pid,
        unity_version,
    }
}

pub fn install_unity_bridge(target_root: &str) -> SidecarResult<InstallUnityBridgeResult> {
    let Some(project_root) = find_unity_project_root(Path::new(target_root.trim())) else {
        return Err("当前目标目录不在 Unity 工程（需包含 Assets/ 与 ProjectSettings/）内".to_string());
    };

    let script_path = bridge_script_path(&project_root);
    write_file_atomic(&script_path, VEXEL_UNITY_BRIDGE_CS)?;

    // Optional zero-dependency accelerator: if Unity-Skills happens to be running on this exact project,
    // trigger an immediate AssetDatabase.Refresh so Unity compiles VexelUnityBridge.cs in the background.
    let mut refresh_triggered = try_trigger_unity_skills_refresh(&project_root);

    // If Unity is open but Unity-Skills isn't present, bring Unity to foreground once so Unity auto-imports & compiles.
    if !refresh_triggered && project_root.join("Temp").join("UnityLockfile").exists() {
        let project_name = project_root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if focus_unity_window(None, project_name) {
            refresh_triggered = true;
        }
    }

    let status = get_unity_bridge_status(target_root);
    Ok(InstallUnityBridgeResult {
        installed: true,
        script_path: script_path.to_string_lossy().to_string(),
        refresh_triggered,
        status,
    })
}

fn dispatch_bridge_command(
    project_root: &Path,
    action: &str,
    asset_path: &str,
    refresh: bool,
    focus_window: bool,
    timeout: Duration,
) -> SidecarResult<(Option<BridgeAckPayload>, bool)> {
    let req_id = Uuid::new_v4().to_string();
    let dir = bridge_dir(project_root);
    let cmd_path = dir.join("command.json");
    let ack_path = dir.join("ack.json");

    let payload = BridgeCommandPayload {
        id: req_id.clone(),
        action: action.to_string(),
        asset_path: asset_path.to_string(),
        refresh,
    };
    let json_text =
        serde_json::to_string(&payload).map_err(|e| format!("序列化桥接指令失败: {e}"))?;
    write_file_atomic(&cmd_path, &json_text)?;

    let mut focused = false;
    if focus_window {
        let hb_pid = read_heartbeat(project_root)
            .map(|h| h.pid)
            .filter(|&p| p > 0 && is_pid_alive(p));
        let project_name = project_root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        focused = focus_unity_window(hb_pid, project_name);
    }

    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(raw) = fs::read_to_string(&ack_path) {
            if let Ok(ack) = serde_json::from_str::<BridgeAckPayload>(&raw) {
                if ack.id == req_id {
                    return Ok((Some(ack), focused));
                }
            }
        }
        thread::sleep(Duration::from_millis(40));
    }

    Ok((None, focused))
}

pub fn locate_in_unity(
    target_root: &str,
    target_abs_path: &str,
    focus_window: bool,
    refresh: bool,
) -> SidecarResult<UnityLocateResult> {
    let target_abs = PathBuf::from(target_abs_path.trim());
    let project_root = find_unity_project_root(Path::new(target_root.trim()))
        .or_else(|| find_unity_project_root(&target_abs));

    let Some(project_root) = project_root else {
        return Ok(UnityLocateResult {
            ok: false,
            code: "not_unity_project".to_string(),
            asset_path: None,
            message: "未识别到 Unity 工程根目录（缺少 Assets/ 与 ProjectSettings/）".to_string(),
            focused_window: false,
        });
    };

    let Some(asset_path) = to_unity_asset_path(&project_root, &target_abs) else {
        return Ok(UnityLocateResult {
            ok: false,
            code: "outside_assets".to_string(),
            asset_path: None,
            message: format!("目标路径不在 Unity Assets/ 目录内: {}", target_abs.display()),
            focused_window: false,
        });
    };

    if !bridge_script_path(&project_root).is_file() {
        return Ok(UnityLocateResult {
            ok: false,
            code: "bridge_not_installed".to_string(),
            asset_path: Some(asset_path),
            message: format!("尚未在工程中安装定位桥脚本 ({BRIDGE_SCRIPT_REL})"),
            focused_window: false,
        });
    }

    let status_before = get_unity_bridge_status(&project_root.to_string_lossy());
    if !status_before.unity_open {
        return Ok(UnityLocateResult {
            ok: false,
            code: "unity_not_running".to_string(),
            asset_path: Some(asset_path),
            message: "未检测到当前 Unity 工程处于打开状态，请先打开 Unity Editor".to_string(),
            focused_window: false,
        });
    }

    let (ack_opt, focused) = dispatch_bridge_command(
        &project_root,
        "locate",
        &asset_path,
        refresh,
        focus_window,
        Duration::from_millis(2800),
    )?;

    match ack_opt {
        Some(ack) if ack.ok => Ok(UnityLocateResult {
            ok: true,
            code: "ok".to_string(),
            asset_path: Some(if ack.asset_path.is_empty() {
                asset_path
            } else {
                ack.asset_path
            }),
            message: ack.message,
            focused_window: focused,
        }),
        Some(ack) => Ok(UnityLocateResult {
            ok: false,
            code: "asset_not_found".to_string(),
            asset_path: Some(asset_path),
            message: ack.message,
            focused_window: focused,
        }),
        None => Ok(UnityLocateResult {
            ok: false,
            code: "timeout_or_compiling".to_string(),
            asset_path: Some(asset_path),
            message: "Unity 暂未响应定位指令（可能正在编译脚本、处于弹窗状态，或需切回 Unity 完成首次编译）"
                .to_string(),
            focused_window: focused,
        }),
    }
}

pub fn refresh_unity_assets(target_root: &str, wait_ack: bool) -> SidecarResult<UnityRefreshResult> {
    let Some(project_root) = find_unity_project_root(Path::new(target_root.trim())) else {
        return Ok(UnityRefreshResult {
            ok: false,
            code: "not_unity_project".to_string(),
            message: "未识别到 Unity 工程根目录".to_string(),
        });
    };

    if !bridge_script_path(&project_root).is_file() {
        return Ok(UnityRefreshResult {
            ok: false,
            code: "bridge_not_installed".to_string(),
            message: format!("尚未安装 {BRIDGE_SCRIPT_REL}"),
        });
    }

    let status = get_unity_bridge_status(&project_root.to_string_lossy());
    if !status.unity_open {
        return Ok(UnityRefreshResult {
            ok: false,
            code: "unity_not_running".to_string(),
            message: "Unity 未打开当前工程".to_string(),
        });
    }

    let timeout = if wait_ack {
        Duration::from_millis(3200)
    } else {
        Duration::from_millis(120)
    };
    let (ack_opt, _) = dispatch_bridge_command(&project_root, "refresh", "", false, false, timeout)?;
    match ack_opt {
        Some(ack) if ack.ok => Ok(UnityRefreshResult {
            ok: true,
            code: "ok".to_string(),
            message: ack.message,
        }),
        Some(ack) => Ok(UnityRefreshResult {
            ok: false,
            code: "failed".to_string(),
            message: ack.message,
        }),
        None => Ok(UnityRefreshResult {
            ok: !wait_ack,
            code: if wait_ack {
                "timeout_or_compiling".to_string()
            } else {
                "dispatched".to_string()
            },
            message: if wait_ack {
                "已发送刷新指令，Unity 可能正在编译或后台休眠".to_string()
            } else {
                "已通知 Unity 刷新 AssetDatabase".to_string()
            },
        }),
    }
}

/// Optional best-effort helper: if the user's machine already runs Unity-Skills on this exact project,
/// send a tiny local HTTP POST to trigger immediate AssetDatabase.Refresh right after installing the C# script.
fn try_trigger_unity_skills_refresh(project_root: &Path) -> bool {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let Some(home) = home else {
        return false;
    };
    let reg_path = home.join(".unity_skills").join("registry.json");
    let Ok(raw) = fs::read_to_string(reg_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let Some(obj) = val.as_object() else {
        return false;
    };

    let want = norm_slash(project_root).to_ascii_lowercase();
    let mut matched_port: Option<u16> = None;
    for (k, entry) in obj {
        let entry_path = entry
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or(k.as_str());
        let status = entry.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if norm_slash(Path::new(entry_path)).to_ascii_lowercase() == want
            && status.eq_ignore_ascii_case("running")
        {
            if let Some(p) = entry.get("port").and_then(|v| v.as_u64()) {
                if (1024..=65535).contains(&p) {
                    matched_port = Some(p as u16);
                    break;
                }
            }
        }
    }

    let Some(port) = matched_port else {
        return false;
    };

    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(450)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let body = r#"{"action":"refresh"}"#;
    let req = format!(
        "POST /skill/asset HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    head.contains(" 200 ")
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
        fn GetExitCodeProcess(process: isize, exit_code: *mut u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }

    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h == 0 {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(h, &mut code);
        CloseHandle(h);
        ok != 0 && code == STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
    #[cfg(not(target_os = "linux"))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

#[cfg(windows)]
fn focus_unity_window(target_pid: Option<u32>, project_name: &str) -> bool {
    const GW_OWNER: u32 = 4;
    const SW_RESTORE: i32 = 9;
    const SW_SHOW: i32 = 5;
    const ASFW_ANY: u32 = 0xFFFF_FFFF;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(
            cb: unsafe extern "system" fn(isize, isize) -> i32,
            lparam: isize,
        ) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, process_id: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn GetWindow(hwnd: isize, cmd: u32) -> isize;
        fn GetWindowTextW(hwnd: isize, buf: *mut u16, max_count: i32) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
        fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
        fn GetForegroundWindow() -> isize;
        fn AttachThreadInput(id_attach: u32, id_attach_to: u32, attach: i32) -> i32;
        fn BringWindowToTop(hwnd: isize) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
        fn AllowSetForegroundWindow(process_id: u32) -> i32;
    }

    struct SearchState {
        target_pid: Option<u32>,
        project_lower: String,
        best_hwnd: isize,
        best_score: i32,
    }

    unsafe extern "system" fn enum_cb(hwnd: isize, lparam: isize) -> i32 {
        let state = &mut *(lparam as *mut SearchState);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        if GetWindow(hwnd, GW_OWNER) != 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);

        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]);
        let title_low = title.to_ascii_lowercase();

        let mut score = 0;
        if let Some(want_pid) = state.target_pid {
            if pid != want_pid {
                return 1;
            }
            score += 100;
            if title_low.contains("unity") {
                score += 50;
            }
            if !state.project_lower.is_empty() && title_low.contains(&state.project_lower) {
                score += 40;
            }
        } else {
            if !title_low.contains("unity") {
                return 1;
            }
            if !state.project_lower.is_empty() && title_low.contains(&state.project_lower) {
                score += 120;
            } else {
                return 1;
            }
        }

        if score > state.best_score {
            state.best_score = score;
            state.best_hwnd = hwnd;
        }
        1
    }

    let mut state = SearchState {
        target_pid,
        project_lower: project_name.trim().to_ascii_lowercase(),
        best_hwnd: 0,
        best_score: 0,
    };

    unsafe {
        EnumWindows(enum_cb, &mut state as *mut SearchState as isize);
        let hwnd = state.best_hwnd;
        if hwnd == 0 {
            return false;
        }

        AllowSetForegroundWindow(ASFW_ANY);
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }

        let fg = GetForegroundWindow();
        let cur_tid = GetCurrentThreadId();
        let fg_tid = if fg != 0 {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());

        if fg_tid != 0 && fg_tid != cur_tid {
            AttachThreadInput(cur_tid, fg_tid, 1);
        }
        if target_tid != 0 && target_tid != cur_tid {
            AttachThreadInput(cur_tid, target_tid, 1);
        }

        BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd) != 0;

        if target_tid != 0 && target_tid != cur_tid {
            AttachThreadInput(cur_tid, target_tid, 0);
        }
        if fg_tid != 0 && fg_tid != cur_tid {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
        ok
    }
}

#[cfg(target_os = "macos")]
fn focus_unity_window(_target_pid: Option<u32>, _project_name: &str) -> bool {
    std::process::Command::new("osascript")
        .args(["-e", r#"tell application "Unity" to activate"#])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn focus_unity_window(_target_pid: Option<u32>, _project_name: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_fake_unity_project(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "vexel_unity_bridge_test_{}_{}",
            tag,
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(root.join("Assets").join("Arts").join("UI")).unwrap();
        fs::create_dir_all(root.join("ProjectSettings")).unwrap();
        fs::create_dir_all(root.join("Temp")).unwrap();
        fs::create_dir_all(root.join("Library")).unwrap();
        root
    }

    #[test]
    fn finds_unity_project_root_and_computes_asset_path() {
        let proj = mk_fake_unity_project("root");
        let deep = proj.join("Assets").join("Arts").join("UI");
        let found = find_unity_project_root(&deep).expect("should find project root");
        assert_eq!(norm_slash(&found), norm_slash(&proj));

        let file = deep.join("btn_ok.png");
        let asset_path = to_unity_asset_path(&found, &file).expect("should compute Assets/ path");
        assert_eq!(asset_path, "Assets/Arts/UI/btn_ok.png");

        let outside = proj.join("Packages").join("manifest.json");
        assert!(to_unity_asset_path(&found, &outside).is_none());

        let _ = fs::remove_dir_all(&proj);
    }

    #[test]
    fn install_bridge_and_locate_ack_roundtrip() {
        let proj = mk_fake_unity_project("roundtrip");
        let arts = proj.join("Assets").join("Arts");

        let st0 = get_unity_bridge_status(&arts.to_string_lossy());
        assert!(st0.is_unity_project);
        assert!(!st0.bridge_installed);
        assert!(!st0.unity_open);

        let installed = install_unity_bridge(&arts.to_string_lossy()).expect("install");
        assert!(installed.installed);
        assert!(installed.status.bridge_installed);
        assert_eq!(installed.status.bridge_version, Some(LATEST_BRIDGE_VERSION));
        assert!(!installed.status.needs_update);

        // Simulate open Unity Editor via Temp/UnityLockfile + mock Unity polling thread
        fs::write(proj.join("Temp").join("UnityLockfile"), b"").unwrap();
        let asset_file = arts.join("UI").join("icon_star.png");
        fs::write(&asset_file, b"png").unwrap();

        let proj_clone = proj.clone();
        let sim = thread::spawn(move || {
            let cmd_path = bridge_dir(&proj_clone).join("command.json");
            let ack_path = bridge_dir(&proj_clone).join("ack.json");
            for _ in 0..80 {
                if let Ok(raw) = fs::read_to_string(&cmd_path) {
                    let _ = fs::remove_file(&cmd_path);
                    let cmd: BridgeCommandPayload = serde_json::from_str(&raw).unwrap();
                    let ack = serde_json::json!({
                        "id": cmd.id,
                        "ok": true,
                        "assetPath": cmd.asset_path,
                        "message": "Located in mock Unity",
                        "handledAtMs": now_ms(),
                    });
                    write_file_atomic(&ack_path, &ack.to_string()).unwrap();
                    return;
                }
                thread::sleep(Duration::from_millis(15));
            }
        });

        let res = locate_in_unity(
            &arts.to_string_lossy(),
            &asset_file.to_string_lossy(),
            false,
            false,
        )
        .expect("locate");
        sim.join().unwrap();

        assert!(res.ok, "expected ok locate, got: {res:?}");
        assert_eq!(res.code, "ok");
        assert_eq!(
            res.asset_path.as_deref(),
            Some("Assets/Arts/UI/icon_star.png")
        );

        let _ = fs::remove_dir_all(&proj);
    }
}
