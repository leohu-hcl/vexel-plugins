use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use chrono::Utc;
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use image::{GenericImageView, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sidecar_common::{extension_lower, SidecarResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathMappingRule {
    pub source_prefix: String,
    pub target_prefix: String,
}

pub fn default_exclude_globs() -> Vec<String> {
    vec![
        "**/*效果图*".to_string(),
        "**/*标注*".to_string(),
        "**/*说明*".to_string(),
        "**/*.psd".to_string(),
        "**/*.psb".to_string(),
        "**/Thumbs.db".to_string(),
        "**/.DS_Store".to_string(),
        "**/desktop.ini".to_string(),
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSyncConfig {
    #[serde(default)]
    pub target_root: String,
    #[serde(default)]
    pub mappings: Vec<PathMappingRule>,
    /// When true, assets whose source relPath does not match any `mappings` rule are skipped.
    #[serde(default = "default_true")]
    pub only_mapped: bool,
    /// When true, skip assets whose relPath contains non-ASCII characters (e.g. Chinese mockups/notes).
    #[serde(default = "default_true")]
    pub skip_non_ascii: bool,
    /// Glob patterns (case-insensitive) for source relPaths to skip during preview and sync.
    #[serde(default = "default_exclude_globs")]
    pub exclude_globs: Vec<String>,
    #[serde(default)]
    pub flat: bool,
    #[serde(default)]
    pub trim_transparent: bool,
    #[serde(default)]
    pub align_multiple_of_4: bool,
    #[serde(default = "default_true")]
    pub write_unity_meta: bool,
    #[serde(default = "default_true")]
    pub backup_before_overwrite: bool,
    #[serde(default = "default_true")]
    pub auto_mark_synced: bool,
    #[serde(default)]
    pub notify_webhook: bool,
}

fn default_true() -> bool {
    true
}

impl Default for ExportSyncConfig {
    fn default() -> Self {
        Self {
            target_root: String::new(),
            mappings: Vec::new(),
            only_mapped: true,
            skip_non_ascii: true,
            exclude_globs: default_exclude_globs(),
            flat: false,
            trim_transparent: false,
            align_multiple_of_4: false,
            write_unity_meta: true,
            backup_before_overwrite: true,
            auto_mark_synced: true,
            notify_webhook: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SyncItemInput {
    pub rel_path: String,
    pub source_path: PathBuf,
    pub content_hash: String,
    pub human_note: String,
    pub nine_slice_override: Option<[u32; 4]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameCandidate {
    pub target_rel_path: String,
    pub target_abs_path: String,
    /// `"exact_hash_renamed"` | `"exact_hash_moved"` | `"moved_same_name"` | `"similar_name"`
    pub match_kind: String,
    /// 0..=100 confidence score (100 = identical SHA-256 bytes, 90 = same filename in another folder, 80..85 = fuzzy/prefix rename)
    pub confidence: u8,
    pub target_size_bytes: u64,
    pub suggested_source_prefix: String,
    pub suggested_target_prefix: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedMappingRule {
    pub source_prefix: String,
    pub target_prefix: String,
    pub match_count: usize,
    /// `"wildcard_rename"` | `"wildcard_move"` | `"exact_file"`
    pub rule_kind: String,
    pub sample_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreviewItem {
    pub rel_path: String,
    pub source_path: String,
    pub target_rel_path: String,
    pub target_abs_path: String,
    pub target_exists: bool,
    /// `"new"` | `"overwrite"` | `"identical"` | `"rename_unity"` | `"moved_target"`
    pub change_kind: String,
    pub source_size_bytes: u64,
    pub target_size_bytes: Option<u64>,
    pub is_visual: bool,
    pub will_process_png: bool,
    pub has_unity_meta: bool,
    pub nine_slice: Option<[u32; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rename_candidates: Vec<RenameCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreviewResult {
    pub workspace_id: String,
    pub target_root: String,
    pub total_items: usize,
    pub overwrite_count: usize,
    pub new_count: usize,
    #[serde(default)]
    pub identical_count: usize,
    /// Count of assets whose filename differs from an existing Unity asset (action: rename Unity file + .meta).
    #[serde(default)]
    pub rename_count: usize,
    /// Count of assets with the same filename in another Unity directory (action: adopt folder mapping).
    #[serde(default)]
    pub moved_count: usize,
    /// Combined count (`rename_count + moved_count`), retained for compatibility.
    #[serde(default)]
    pub rename_candidate_count: usize,
    pub meta_patch_count: usize,
    #[serde(default)]
    pub skipped_unmapped_count: usize,
    #[serde(default)]
    pub skipped_ignored_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub suggested_mappings: Vec<SuggestedMappingRule>,
    pub items: Vec<SyncPreviewItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMetaItemInput {
    pub rel_path: String,
    pub source_path: String,
    pub old_target_abs_path: String,
    pub new_target_abs_path: String,
    #[serde(default)]
    pub content_hash: String,
    #[serde(default)]
    pub human_note: String,
    #[serde(default)]
    pub nine_slice_override: Option<[u32; 4]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMetaItemOutcome {
    pub rel_path: String,
    pub content_hash: String,
    pub old_target_abs_path: String,
    pub new_target_abs_path: String,
    /// `"renamed"` | `"dedup_same_target"` | `"failed"`
    pub status: String,
    pub meta_renamed: bool,
    pub content_updated: bool,
    pub unity_meta_patched: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMetaResult {
    pub workspace_id: String,
    pub target_root: String,
    pub renamed_count: usize,
    pub meta_renamed_count: usize,
    pub content_updated_count: usize,
    pub unity_meta_patched_count: usize,
    pub dedup_count: usize,
    pub failed_count: usize,
    pub backup_dir: Option<String>,
    pub marked_synced_paths: Vec<String>,
    pub items: Vec<RenameMetaItemOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncItemOutcome {
    pub rel_path: String,
    pub content_hash: String,
    pub target_abs_path: String,
    pub status: String, // "exported" | "overwritten" | "skipped_identical" | "failed"
    pub unity_meta_updated: bool,
    pub trimmed_or_padded: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncExecutionResult {
    pub workspace_id: String,
    pub target_root: String,
    pub exported_count: usize,
    pub overwritten_count: usize,
    pub skipped_identical_count: usize,
    #[serde(default)]
    pub skipped_unmapped_count: usize,
    #[serde(default)]
    pub skipped_ignored_count: usize,
    pub failed_count: usize,
    pub unity_meta_updated_count: usize,
    pub backup_dir: Option<String>,
    pub marked_synced_paths: Vec<String>,
    pub items: Vec<SyncItemOutcome>,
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

fn clean_rel_prefix(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_matches('/')
        .to_string()
}

fn split_dir_and_name(rel: &str) -> (&str, &str) {
    match rel.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", rel),
    }
}

fn file_stem_lower(file_name: &str) -> String {
    match file_name.rsplit_once('.') {
        Some((stem, _)) => stem.to_ascii_lowercase(),
        None => file_name.to_ascii_lowercase(),
    }
}

pub fn compile_exclude_globs(patterns: &[String]) -> GlobSet {
    let mut builder = GlobSetBuilder::new();
    for raw in patterns {
        let p = raw.trim().replace('\\', "/");
        if p.is_empty() {
            continue;
        }
        if let Ok(g) = GlobBuilder::new(&p).case_insensitive(true).build() {
            builder.add(g);
        }
        if !p.starts_with("**/") {
            if let Ok(g) = GlobBuilder::new(&format!("**/{p}"))
                .case_insensitive(true)
                .build()
            {
                builder.add(g);
            }
        }
    }
    builder.build().unwrap_or_else(|_| GlobSet::empty())
}

pub fn should_ignore_rel_path(
    rel_path: &str,
    skip_non_ascii: bool,
    exclude_set: &GlobSet,
) -> bool {
    let clean = clean_rel_prefix(rel_path);
    if skip_non_ascii && !clean.is_ascii() {
        return true;
    }
    if exclude_set.is_match(&clean) {
        return true;
    }
    false
}

/// Resolves target relative path along with whether `rel_path` matched a `mappings` rule.
/// Priority (highest wins):
///   3. Exact file mapping (`sourcePrefix == relPath`)
///   2. Wildcard prefix mapping (`sourcePrefix` ends with `*`, e.g. `dir/old_*` -> `dst/new_*` or `dstDir`)
///   1. Directory prefix mapping (`relPath` under `sourcePrefix/`)
///   0. Empty `sourcePrefix` fallback
pub fn resolve_target_rel_path_with_match(
    rel_path: &str,
    mappings: &[PathMappingRule],
    flat: bool,
) -> (String, bool) {
    let clean = clean_rel_prefix(rel_path);
    let lower_clean = clean.to_ascii_lowercase();

    let mut best_score: Option<(u8, usize)> = None;
    let mut best_mapped: Option<String> = None;

    for rule in mappings {
        let src_prefix = clean_rel_prefix(&rule.source_prefix);
        let dst = clean_rel_prefix(&rule.target_prefix);

        if src_prefix.is_empty() {
            let score = (0u8, 0usize);
            if best_score.map(|s| score > s).unwrap_or(true) {
                let joined = if dst.is_empty() {
                    clean.clone()
                } else {
                    format!("{dst}/{clean}")
                };
                best_score = Some(score);
                best_mapped = Some(joined);
            }
            continue;
        }

        // Tier 2: Wildcard prefix rule (`sourcePrefix` ends with `*`)
        if let Some(lit_raw) = src_prefix.strip_suffix('*') {
            let lit = lit_raw.trim_start_matches('/');
            if lit.is_empty() {
                continue;
            }
            let lower_lit = lit.to_ascii_lowercase();
            if lower_clean.starts_with(&lower_lit) {
                let score = (2u8, lit.len());
                if best_score.map(|s| score >= s).unwrap_or(true) {
                    let remainder = &clean[lit.len()..];
                    let mapped = if let Some(dst_lit_raw) = dst.strip_suffix('*') {
                        let dst_lit = dst_lit_raw.trim_start_matches('/');
                        format!("{dst_lit}{remainder}")
                    } else if dst.is_empty() {
                        clean.clone()
                    } else {
                        let (_, file_name) = split_dir_and_name(&clean);
                        format!("{dst}/{file_name}")
                    };
                    best_score = Some(score);
                    best_mapped = Some(mapped);
                }
            }
            continue;
        }

        let lower_prefix = src_prefix.to_ascii_lowercase();

        // Tier 3: Exact file match
        if lower_clean == lower_prefix {
            let score = (3u8, src_prefix.len());
            if best_score.map(|s| score >= s).unwrap_or(true) {
                let mapped = if dst.is_empty() {
                    clean.clone()
                } else {
                    dst
                };
                best_score = Some(score);
                best_mapped = Some(mapped);
            }
            continue;
        }

        // Tier 1: Directory prefix match
        if lower_clean.starts_with(&format!("{lower_prefix}/")) {
            let score = (1u8, src_prefix.len());
            if best_score.map(|s| score >= s).unwrap_or(true) {
                let rest = &clean[src_prefix.len() + 1..];
                let mapped = match (dst.is_empty(), rest.is_empty()) {
                    (true, true) => clean.clone(),
                    (true, false) => rest.to_string(),
                    (false, true) => dst,
                    (false, false) => format!("{dst}/{rest}"),
                };
                best_score = Some(score);
                best_mapped = Some(mapped);
            }
        }
    }

    let matched = best_mapped.is_some();
    if flat {
        let (_, base_name) = split_dir_and_name(&clean);
        return (base_name.to_string(), matched);
    }

    let resolved = best_mapped.unwrap_or(clean);
    (resolved, matched)
}

#[allow(dead_code)]
pub fn resolve_target_rel_path(
    rel_path: &str,
    mappings: &[PathMappingRule],
    flat: bool,
) -> String {
    resolve_target_rel_path_with_match(rel_path, mappings, flat).0
}

/// Parses Unity 9-slice border `[left, bottom, right, top]` from human notes.
/// Accepts both V2 `[9-Slice Unity L=12 B=14 R=12 T=16]` and V1 `[9-Slice l:12 b:14 r:12 t:16]`.
pub fn parse_nine_slice_from_note(note: &str) -> Option<[u32; 4]> {
    let lower = note.to_ascii_lowercase();
    if !lower.contains("9-slice") && !lower.contains("spriteborder") && !lower.contains("九宫格") {
        return None;
    }

    let extract_val = |key: char| -> Option<u32> {
        let bytes = lower.as_bytes();
        let k = key as u8;
        let mut i = 0usize;
        while i + 2 < bytes.len() {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok && bytes[i] == k && (bytes[i + 1] == b'=' || bytes[i + 1] == b':') {
                let mut j = i + 2;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                let start = j;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j > start {
                    if let Ok(v) = lower[start..j].parse::<u32>() {
                        return Some(v);
                    }
                }
            }
            i += 1;
        }
        None
    };

    let l = extract_val('l')?;
    let b = extract_val('b')?;
    let r = extract_val('r')?;
    let t = extract_val('t')?;
    Some([l, b, r, t])
}

/// Losslessly patches `spriteBorder: {x: L, y: B, z: R, w: T}` inside an existing Unity `.meta` file.
pub fn write_unity_meta_sprite_border(meta_path: &Path, border: [u32; 4]) -> SidecarResult<bool> {
    if !meta_path.is_file() {
        return Ok(false);
    }
    let content = fs::read_to_string(meta_path).map_err(|e| format!("读取 .meta 失败: {e}"))?;
    let line_ending = if content.contains("\r\n") { "\r\n" } else { "\n" };
    let replacement = format!(
        "{{x: {}, y: {}, z: {}, w: {}}}",
        border[0], border[1], border[2], border[3]
    );

    let mut found = false;
    let mut updated_lines: Vec<String> = Vec::new();
    for raw_line in content.lines() {
        let trimmed = raw_line.trim_start();
        if trimmed.starts_with("spriteBorder:") {
            let indent_len = raw_line.len() - trimmed.len();
            let indent = &raw_line[..indent_len];
            updated_lines.push(format!("{indent}spriteBorder: {replacement}"));
            found = true;
        } else {
            updated_lines.push(raw_line.to_string());
        }
    }

    if !found {
        return Ok(false);
    }

    let mut out = updated_lines.join(line_ending);
    if content.ends_with('\n') {
        out.push_str(line_ending);
    }
    if out == content {
        return Ok(false);
    }
    fs::write(meta_path, out).map_err(|e| format!("写入 .meta 失败: {e}"))?;
    Ok(true)
}

/// Reads a PNG file, optionally trims transparent margins (`alpha > 2`) and/or pads centered to 4px multiples.
/// Returns `(encoded_png_bytes, modified)`.
pub fn process_png_for_export(
    source_path: &Path,
    trim_transparent: bool,
    align_multiple_of_4: bool,
) -> SidecarResult<(Vec<u8>, bool)> {
    if !trim_transparent && !align_multiple_of_4 {
        return Ok((
            fs::read(source_path).map_err(|e| format!("读取文件失败: {e}"))?,
            false,
        ));
    }
    let img = image::open(source_path).map_err(|e| format!("读取 PNG 失败: {e}"))?;
    let (orig_w, orig_h) = img.dimensions();
    let mut rgba = img.to_rgba8();
    let mut changed = false;

    if trim_transparent && orig_w > 0 && orig_h > 0 {
        let mut min_x = orig_w;
        let mut min_y = orig_h;
        let mut max_x = 0u32;
        let mut max_y = 0u32;
        let mut any_opaque = false;

        for (x, y, px) in rgba.enumerate_pixels() {
            if px.0[3] > 2 {
                any_opaque = true;
                if x < min_x {
                    min_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if x > max_x {
                    max_x = x;
                }
                if y > max_y {
                    max_y = y;
                }
            }
        }

        if any_opaque {
            let tw = max_x - min_x + 1;
            let th = max_y - min_y + 1;
            if tw < orig_w || th < orig_h {
                let mut cropped = RgbaImage::new(tw, th);
                for y in 0..th {
                    for x in 0..tw {
                        cropped.put_pixel(x, y, *rgba.get_pixel(min_x + x, min_y + y));
                    }
                }
                rgba = cropped;
                changed = true;
            }
        }
    }

    if align_multiple_of_4 {
        let (w, h) = rgba.dimensions();
        let target_w = ((w + 3) / 4) * 4;
        let target_h = ((h + 3) / 4) * 4;
        if target_w != w || target_h != h {
            let offset_x = (target_w - w) / 2;
            let offset_y = (target_h - h) / 2;
            let mut padded = RgbaImage::from_pixel(target_w, target_h, Rgba([0, 0, 0, 0]));
            for y in 0..h {
                for x in 0..w {
                    padded.put_pixel(offset_x + x, offset_y + y, *rgba.get_pixel(x, y));
                }
            }
            rgba = padded;
            changed = true;
        }
    }

    if !changed {
        return Ok((
            fs::read(source_path).map_err(|e| format!("读取文件失败: {e}"))?,
            false,
        ));
    }

    let mut buf = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("编码 PNG 失败: {e}"))?;
    Ok((buf.into_inner(), true))
}

fn unity_meta_path_for(asset_path: &Path) -> PathBuf {
    let mut os = asset_path.as_os_str().to_os_string();
    os.push(".meta");
    PathBuf::from(os)
}

pub fn is_visual_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "tga"
            | "tif"
            | "tiff"
            | "svg"
            | "psd"
            | "psb"
    )
}

pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "tif" | "tiff" => "image/tiff",
        "tga" => "image/x-tga",
        "psd" | "psb" => "image/vnd.adobe.photoshop",
        _ => "application/octet-stream",
    }
}

fn files_identical_bytes(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else {
        return false;
    };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(ba), Ok(bb)) = (fs::read(a), fs::read(b)) else {
        return false;
    };
    ba == bb
}

fn sha256_file(path: &Path) -> Option<[u8; 32]> {
    let mut f = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Some(out)
}

fn sha256_bytes(bytes: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn is_single_transposition(a: &str, b: &str) -> bool {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    if ac.len() != bc.len() {
        return false;
    }
    let diffs: Vec<usize> = (0..ac.len()).filter(|&i| ac[i] != bc[i]).collect();
    diffs.len() == 2
        && diffs[1] == diffs[0] + 1
        && ac[diffs[0]] == bc[diffs[1]]
        && ac[diffs[1]] == bc[diffs[0]]
}

fn is_typo_match(a: &str, b: &str) -> Option<u8> {
    if is_single_transposition(a, b) {
        return Some(88);
    }
    if let Some(dist) = levenshtein_bounded(a, b, 1) {
        if dist == 1 {
            return Some(86);
        }
    }
    // Allow distance=2 only for long identifiers where the trailing token itself isn't a totally different short word
    if a.len() >= 20 && b.len() >= 20 {
        if let Some(dist) = levenshtein_bounded(a, b, 2) {
            if dist <= 2 {
                let a_last = a.rsplit('_').next().unwrap_or(a);
                let b_last = b.rsplit('_').next().unwrap_or(b);
                if a_last == b_last || (a_last.len() >= 4 && b_last.len() >= 4) {
                    return Some(82);
                }
            }
        }
    }
    None
}
/// Bounded Levenshtein distance; returns `None` immediately when distance exceeds `max_dist`.
fn levenshtein_bounded(a: &str, b: &str, max_dist: usize) -> Option<usize> {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let (la, lb) = (ac.len(), bc.len());
    if la.abs_diff(lb) > max_dist {
        return None;
    }
    let mut prev: Vec<usize> = (0..=lb).collect();
    let mut curr = vec![0usize; lb + 1];
    for i in 1..=la {
        curr[0] = i;
        let mut row_min = curr[0];
        for j in 1..=lb {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            let val = (prev[j] + 1)
                .min(curr[j - 1] + 1)
                .min(prev[j - 1] + cost);
            curr[j] = val;
            if val < row_min {
                row_min = val;
            }
        }
        if row_min > max_dist {
            return None;
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    if prev[lb] <= max_dist {
        Some(prev[lb])
    } else {
        None
    }
}

struct TargetFileEntry {
    rel_path: String,
    abs_path: PathBuf,
    dir_lower: String,
    file_name_lower: String,
    stem_lower: String,
    ext_lower: String,
    size_bytes: u64,
}

struct UnityTargetIndex {
    files: Vec<TargetFileEntry>,
    by_size: HashMap<u64, Vec<usize>>,
    by_filename_lower: HashMap<String, Vec<usize>>,
    by_dir_lower: HashMap<String, Vec<usize>>,
    hash_cache: HashMap<usize, Option<[u8; 32]>>,
}

impl UnityTargetIndex {
    fn scan(target_root: &Path) -> Self {
        let mut files = Vec::new();
        let mut by_size: HashMap<u64, Vec<usize>> = HashMap::new();
        let mut by_filename_lower: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_dir_lower: HashMap<String, Vec<usize>> = HashMap::new();

        if target_root.is_dir() {
            let mut stack = vec![target_root.to_path_buf()];
            while let Some(dir) = stack.pop() {
                let Ok(entries) = fs::read_dir(&dir) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with('.') {
                        continue;
                    }
                    let Ok(ft) = entry.file_type() else {
                        continue;
                    };
                    if ft.is_dir() {
                        stack.push(path);
                    } else if ft.is_file() {
                        if name.to_ascii_lowercase().ends_with(".meta") {
                            continue;
                        }
                        let Ok(rel_os) = path.strip_prefix(target_root) else {
                            continue;
                        };
                        let rel_path = rel_os.to_string_lossy().replace('\\', "/");
                        let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                        let (dir_part, file_part) = split_dir_and_name(&rel_path);
                        let dir_lower = dir_part.to_ascii_lowercase();
                        let file_name_lower = file_part.to_ascii_lowercase();
                        let stem_lower = file_stem_lower(file_part);
                        let ext_lower = extension_lower(file_part);

                        let idx = files.len();
                        files.push(TargetFileEntry {
                            rel_path,
                            abs_path: path,
                            dir_lower: dir_lower.clone(),
                            file_name_lower: file_name_lower.clone(),
                            stem_lower,
                            ext_lower,
                            size_bytes,
                        });
                        by_size.entry(size_bytes).or_default().push(idx);
                        by_filename_lower.entry(file_name_lower).or_default().push(idx);
                        by_dir_lower.entry(dir_lower).or_default().push(idx);
                    }
                }
            }
        }

        Self {
            files,
            by_size,
            by_filename_lower,
            by_dir_lower,
            hash_cache: HashMap::new(),
        }
    }

    fn get_hash(&mut self, idx: usize) -> Option<[u8; 32]> {
        if let Some(cached) = self.hash_cache.get(&idx) {
            return *cached;
        }
        let h = sha256_file(&self.files[idx].abs_path);
        self.hash_cache.insert(idx, h);
        h
    }

    fn find_candidates(
        &mut self,
        src_rel: &str,
        expected_target_rel: &str,
        src_path: &Path,
        src_size: u64,
        processed_png_bytes: Option<&[u8]>,
    ) -> Vec<RenameCandidate> {
        let (_, src_file_name) = split_dir_and_name(src_rel);
        let src_name_lower = src_file_name.to_ascii_lowercase();
        let src_stem_lower = file_stem_lower(src_file_name);
        let src_ext_lower = extension_lower(src_file_name);
        let (expected_dir, _) = split_dir_and_name(expected_target_rel);
        let expected_dir_lower = expected_dir.to_ascii_lowercase();
        let expected_rel_lower = expected_target_rel.to_ascii_lowercase();

        let effective_size = processed_png_bytes
            .map(|b| b.len() as u64)
            .unwrap_or(src_size);

        let mut seen_targets: HashSet<String> = HashSet::new();
        let mut results: Vec<(u8, bool, RenameCandidate)> = Vec::new();

        // 1. Exact byte content match (lazy SHA-256 only within same-size bucket)
        if effective_size > 0 {
            if let Some(indices) = self.by_size.get(&effective_size).cloned() {
                let src_hash = match processed_png_bytes {
                    Some(b) => Some(sha256_bytes(b)),
                    None => sha256_file(src_path),
                };
                if let Some(sh) = src_hash {
                    for idx in indices {
                        if self.files[idx].rel_path.to_ascii_lowercase() == expected_rel_lower {
                            continue;
                        }
                        if self.get_hash(idx) == Some(sh) {
                            let f = &self.files[idx];
                            if !seen_targets.insert(f.rel_path.to_ascii_lowercase()) {
                                continue;
                            }
                            let same_name = f.file_name_lower == src_name_lower;
                            let same_dir = f.dir_lower == expected_dir_lower;
                            let match_kind = if same_name {
                                "exact_hash_moved"
                            } else {
                                "exact_hash_renamed"
                            };
                            results.push((
                                100,
                                same_dir,
                                RenameCandidate {
                                    target_rel_path: f.rel_path.clone(),
                                    target_abs_path: f.abs_path.to_string_lossy().to_string(),
                                    match_kind: match_kind.to_string(),
                                    confidence: 100,
                                    target_size_bytes: f.size_bytes,
                                    suggested_source_prefix: src_rel.to_string(),
                                    suggested_target_prefix: f.rel_path.clone(),
                                },
                            ));
                        }
                    }
                }
            }
        }

        // 2. Same filename in another Unity folder (e.g. modified asset moved to MatchBackground or Fonts)
        if let Some(indices) = self.by_filename_lower.get(&src_name_lower).cloned() {
            for idx in indices {
                let f = &self.files[idx];
                let rel_lower = f.rel_path.to_ascii_lowercase();
                if rel_lower == expected_rel_lower || !seen_targets.insert(rel_lower) {
                    continue;
                }
                let same_dir = f.dir_lower == expected_dir_lower;
                results.push((
                    90,
                    same_dir,
                    RenameCandidate {
                        target_rel_path: f.rel_path.clone(),
                        target_abs_path: f.abs_path.to_string_lossy().to_string(),
                        match_kind: "moved_same_name".to_string(),
                        confidence: 90,
                        target_size_bytes: f.size_bytes,
                        suggested_source_prefix: src_rel.to_string(),
                        suggested_target_prefix: f.rel_path.clone(),
                    },
                ));
            }
        }

        // 3. Similar filename in expected target directory (catches typo fixes or first-segment prefix renames even after image edits)
        if results.is_empty() && src_stem_lower.len() >= 8 {
            let src_tail_after_first = src_stem_lower
                .split_once('_')
                .map(|(_, rest)| rest)
                .filter(|rest| rest.len() >= 8 && rest.contains('_'));

            if let Some(indices) = self.by_dir_lower.get(&expected_dir_lower).cloned() {
                for idx in indices {
                    let f = &self.files[idx];
                    if f.ext_lower != src_ext_lower || f.stem_lower == src_stem_lower {
                        continue;
                    }
                    let rel_lower = f.rel_path.to_ascii_lowercase();
                    if rel_lower == expected_rel_lower || seen_targets.contains(&rel_lower) {
                        continue;
                    }

                    let mut matched_conf: Option<u8> = None;
                    if let Some(conf) = is_typo_match(&src_stem_lower, &f.stem_lower) {
                        matched_conf = Some(conf);
                    } else if let Some(src_tail) = src_tail_after_first {
                        if let Some((_, dst_tail)) = f.stem_lower.split_once('_') {
                            if dst_tail == src_tail {
                                matched_conf = Some(84);
                            }
                        }
                    }

                    if let Some(conf) = matched_conf {
                        seen_targets.insert(rel_lower);
                        results.push((
                            conf,
                            true,
                            RenameCandidate {
                                target_rel_path: f.rel_path.clone(),
                                target_abs_path: f.abs_path.to_string_lossy().to_string(),
                                match_kind: "similar_name".to_string(),
                                confidence: conf,
                                target_size_bytes: f.size_bytes,
                                suggested_source_prefix: src_rel.to_string(),
                                suggested_target_prefix: f.rel_path.clone(),
                            },
                        ));
                    }
                }
            }
        }

        // Sort: highest confidence first -> same expected dir first -> shorter path -> alphabetical
        results.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| a.2.target_rel_path.len().cmp(&b.2.target_rel_path.len()))
                .then_with(|| a.2.target_rel_path.cmp(&b.2.target_rel_path))
        });
        results.truncate(3);
        results.into_iter().map(|(_, _, c)| c).collect()
    }
}

fn longest_common_prefixes(names: &[&str]) -> (Option<String>, Option<String>) {
    if names.len() < 2 {
        return (None, None);
    }
    let first: Vec<char> = names[0].chars().collect();
    let mut prefix_len = first.len();
    for name in &names[1..] {
        let chars: Vec<char> = name.chars().collect();
        let mut k = 0;
        let max_k = prefix_len.min(chars.len());
        while k < max_k && first[k].eq_ignore_ascii_case(&chars[k]) {
            k += 1;
        }
        prefix_len = k;
        if prefix_len == 0 {
            return (None, None);
        }
    }
    let raw: String = first[..prefix_len].iter().collect();
    let token_lcp = if raw.ends_with('_') || raw.ends_with('-') {
        Some(raw.clone())
    } else {
        raw.rfind(|c| c == '_' || c == '-')
            .map(|pos| raw[..=pos].to_string())
    }
    .filter(|s| s.len() >= 4);

    // Strip trailing extension dot if any; allow full raw LCP (e.g. `battle_num_score_0`) when token_lcp conflicts
    let raw_before_dot = raw.split('.').next().unwrap_or(&raw).to_string();
    let raw_lcp = if raw_before_dot.len() >= 6
        && token_lcp.as_deref() != Some(raw_before_dot.as_str())
    {
        Some(raw_before_dot)
    } else {
        None
    };
    (token_lcp, raw_lcp)
}

/// Synthesizes clean, conflict-free **directory/location** mapping rules ONLY for same-filename
/// moved assets (`change_kind == "moved_target"`, confidence >= 90).
/// Filename mismatches (`change_kind == "rename_unity"`) are NEVER converted into rename mappings —
/// filenames stay aligned with art source by renaming the Unity file + `.meta` in place.
fn synthesize_suggested_mappings(items: &[SyncPreviewItem]) -> Vec<SuggestedMappingRule> {
    // Ground-truth desired destination for every preview item (used for conflict-free guard)
    let mut desired_dest_by_src: HashMap<String, String> = HashMap::new();
    for it in items {
        let dest = if it.change_kind == "moved_target" {
            it.rename_candidates
                .first()
                .map(|c| c.target_rel_path.clone())
                .unwrap_or_else(|| it.target_rel_path.clone())
        } else {
            it.target_rel_path.clone()
        };
        desired_dest_by_src.insert(it.rel_path.to_ascii_lowercase(), dest.to_ascii_lowercase());
    }

    let wildcard_is_conflict_free = |src_lit: &str, dst_rule: &str| -> bool {
        let src_lit_lower = src_lit.to_ascii_lowercase();
        let dst_dir_lower = dst_rule.to_ascii_lowercase();

        for (src_lower, desired_lower) in &desired_dest_by_src {
            if !src_lower.starts_with(&src_lit_lower) {
                continue;
            }
            let (_, fname) = split_dir_and_name(src_lower);
            let predicted = format!("{dst_dir_lower}/{fname}");
            if predicted != *desired_lower {
                return false;
            }
        }
        true
    };

    // Group high-confidence same-filename moved assets by `(src_dir, dst_dir)`
    let mut groups: BTreeMap<(String, String), Vec<(&SyncPreviewItem, &RenameCandidate)>> =
        BTreeMap::new();
    for it in items {
        if it.change_kind != "moved_target" {
            continue;
        }
        let Some(top) = it.rename_candidates.first() else {
            continue;
        };
        if top.confidence < 90 {
            continue;
        }
        let (src_dir, sn) = split_dir_and_name(&it.rel_path);
        let (dst_dir, dn) = split_dir_and_name(&top.target_rel_path);
        if !sn.eq_ignore_ascii_case(dn) {
            continue;
        }
        groups
            .entry((src_dir.to_string(), dst_dir.to_string()))
            .or_default()
            .push((it, top));
    }

    let mut suggestions: Vec<SuggestedMappingRule> = Vec::new();
    for ((src_dir, dst_dir), entries) in groups {
        if entries.len() >= 2 {
            let names: Vec<&str> = entries
                .iter()
                .map(|(it, _)| split_dir_and_name(&it.rel_path).1)
                .collect();
            let (token_lcp, raw_lcp) = longest_common_prefixes(&names);
            let mut matched_rule: Option<String> = None;
            for cand_lcp in [token_lcp, raw_lcp].into_iter().flatten() {
                let src_lit = if src_dir.is_empty() {
                    cand_lcp
                } else {
                    format!("{src_dir}/{cand_lcp}")
                };
                if wildcard_is_conflict_free(&src_lit, &dst_dir) {
                    matched_rule = Some(src_lit);
                    break;
                }
            }
            if let Some(src_lit) = matched_rule {
                suggestions.push(SuggestedMappingRule {
                    source_prefix: format!("{src_lit}*"),
                    target_prefix: dst_dir.clone(),
                    match_count: entries.len(),
                    rule_kind: "wildcard_move".to_string(),
                    sample_paths: entries
                        .iter()
                        .take(3)
                        .map(|(it, _)| it.rel_path.clone())
                        .collect(),
                });
                continue;
            }
        }

        // Single-file location mapping (same filename, different Unity directory)
        for (it, cand) in entries {
            suggestions.push(SuggestedMappingRule {
                source_prefix: it.rel_path.clone(),
                target_prefix: cand.target_rel_path.clone(),
                match_count: 1,
                rule_kind: "exact_file".to_string(),
                sample_paths: vec![it.rel_path.clone()],
            });
        }
    }

    suggestions.sort_by(|a, b| {
        b.match_count
            .cmp(&a.match_count)
            .then_with(|| a.source_prefix.cmp(&b.source_prefix))
    });
    suggestions
}

pub fn preview_sync(
    workspace_id: &str,
    config: &ExportSyncConfig,
    items: &[SyncItemInput],
) -> SidecarResult<SyncPreviewResult> {
    let target_root_str = config.target_root.trim();
    if target_root_str.is_empty() {
        return Err("未配置同步目标目录（targetRoot）".into());
    }
    let target_root = PathBuf::from(target_root_str);
    let exclude_set = compile_exclude_globs(&config.exclude_globs);

    let mut preview_items = Vec::with_capacity(items.len());
    let mut overwrite_count = 0usize;
    let mut new_count = 0usize;
    let mut identical_count = 0usize;
    let mut rename_count = 0usize;
    let mut moved_count = 0usize;
    let mut meta_patch_count = 0usize;
    let mut skipped_unmapped_count = 0usize;
    let mut skipped_ignored_count = 0usize;

    // Lazily scan Unity target root only when at least one asset misses its mapped target path
    let mut target_index: Option<UnityTargetIndex> = None;

    for item in items {
        let (target_rel, matched) =
            resolve_target_rel_path_with_match(&item.rel_path, &config.mappings, config.flat);
        if config.only_mapped && !matched {
            skipped_unmapped_count += 1;
            continue;
        }
        if should_ignore_rel_path(&item.rel_path, config.skip_non_ascii, &exclude_set) {
            skipped_ignored_count += 1;
            continue;
        }

        let target_abs = target_root.join(target_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let target_exists = target_abs.is_file();
        let source_size_bytes = fs::metadata(&item.source_path).map(|m| m.len()).unwrap_or(0);
        let target_size_bytes = if target_exists {
            fs::metadata(&target_abs).ok().map(|m| m.len())
        } else {
            None
        };

        let ext = extension_lower(&item.rel_path);
        let is_visual = is_visual_ext(&ext);
        let will_process_png =
            ext == "png" && (config.trim_transparent || config.align_multiple_of_4);

        let mut rename_candidates: Vec<RenameCandidate> = Vec::new();
        let change_kind = if !target_exists {
            let processed_buf = if will_process_png {
                process_png_for_export(
                    &item.source_path,
                    config.trim_transparent,
                    config.align_multiple_of_4,
                )
                .ok()
                .map(|(b, _)| b)
            } else {
                None
            };
            let idx = target_index.get_or_insert_with(|| UnityTargetIndex::scan(&target_root));
            rename_candidates = idx.find_candidates(
                &item.rel_path,
                &target_rel,
                &item.source_path,
                source_size_bytes,
                processed_buf.as_deref(),
            );
            if let Some(top) = rename_candidates.first() {
                if top.match_kind == "exact_hash_renamed" || top.match_kind == "similar_name" {
                    rename_count += 1;
                    "rename_unity".to_string()
                } else {
                    moved_count += 1;
                    "moved_target".to_string()
                }
            } else {
                new_count += 1;
                "new".to_string()
            }
        } else {
            let identical = if will_process_png {
                match (
                    process_png_for_export(
                        &item.source_path,
                        config.trim_transparent,
                        config.align_multiple_of_4,
                    ),
                    fs::read(&target_abs),
                ) {
                    (Ok((processed, _)), Ok(existing)) => processed == existing,
                    _ => false,
                }
            } else {
                files_identical_bytes(&item.source_path, &target_abs)
            };
            if identical {
                identical_count += 1;
                "identical".to_string()
            } else {
                overwrite_count += 1;
                "overwrite".to_string()
            }
        };

        let nine_slice = item
            .nine_slice_override
            .or_else(|| parse_nine_slice_from_note(&item.human_note));
        let has_unity_meta = unity_meta_path_for(&target_abs).is_file();
        if config.write_unity_meta && has_unity_meta && nine_slice.is_some() {
            meta_patch_count += 1;
        }

        preview_items.push(SyncPreviewItem {
            rel_path: item.rel_path.clone(),
            source_path: item.source_path.to_string_lossy().to_string(),
            target_rel_path: target_rel,
            target_abs_path: target_abs.to_string_lossy().to_string(),
            target_exists,
            change_kind,
            source_size_bytes,
            target_size_bytes,
            is_visual,
            will_process_png,
            has_unity_meta,
            nine_slice,
            rename_candidates,
        });
    }

    let suggested_mappings = if moved_count > 0 {
        synthesize_suggested_mappings(&preview_items)
    } else {
        Vec::new()
    };

    Ok(SyncPreviewResult {
        workspace_id: workspace_id.to_string(),
        target_root: target_root.to_string_lossy().to_string(),
        total_items: preview_items.len(),
        overwrite_count,
        new_count,
        identical_count,
        rename_count,
        moved_count,
        rename_candidate_count: rename_count + moved_count,
        meta_patch_count,
        skipped_unmapped_count,
        skipped_ignored_count,
        suggested_mappings,
        items: preview_items,
    })
}

fn normalize_fs_key(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        raw.to_ascii_lowercase()
    } else {
        raw
    }
}

fn is_path_within_root(root: &Path, candidate: &Path) -> bool {
    let norm_root = fs::canonicalize(root)
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    let norm_cand = candidate
        .to_string_lossy()
        .replace('\\', "/");
    // Check parent canonicalization if candidate does not exist yet
    let resolved_cand = if candidate.exists() {
        fs::canonicalize(candidate)
            .unwrap_or_else(|_| candidate.to_path_buf())
            .to_string_lossy()
            .replace('\\', "/")
    } else if let Some(parent) = candidate.parent() {
        if parent.exists() {
            let cp = fs::canonicalize(parent)
                .unwrap_or_else(|_| parent.to_path_buf())
                .to_string_lossy()
                .replace('\\', "/")
                .trim_end_matches('/')
                .to_string();
            let fname = candidate
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            format!("{cp}/{fname}")
        } else {
            norm_cand
        }
    } else {
        norm_cand
    };

    if cfg!(windows) {
        let r = norm_root.trim_start_matches("//?/").to_ascii_lowercase();
        let c = resolved_cand.trim_start_matches("//?/").to_ascii_lowercase();
        c == r || c.starts_with(&format!("{r}/"))
    } else {
        resolved_cand == norm_root || resolved_cand.starts_with(&format!("{norm_root}/"))
    }
}

fn rename_file_safely(old_path: &Path, new_path: &Path) -> SidecarResult<()> {
    if let Some(parent) = new_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;
    }
    let same_case_insensitive = normalize_fs_key(old_path) == normalize_fs_key(new_path);
    if same_case_insensitive && old_path != new_path {
        // Case-only rename on Windows/macOS: hop via temporary sibling name
        let tmp_name = format!(
            ".vexel_ren_{}_{}",
            uuid::Uuid::new_v4().simple(),
            old_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        );
        let tmp_path = old_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(tmp_name);
        fs::rename(old_path, &tmp_path).map_err(|e| format!("重命名中转失败: {e}"))?;
        if let Err(e) = fs::rename(&tmp_path, new_path) {
            let _ = fs::rename(&tmp_path, old_path);
            return Err(format!("重命名目标失败: {e}"));
        }
        return Ok(());
    }

    match fs::rename(old_path, new_path) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(old_path, new_path).map_err(|e| format!("跨卷复制文件失败: {e}"))?;
            fs::remove_file(old_path).map_err(|e| format!("清理旧文件失败: {e}"))?;
            Ok(())
        }
    }
}

/// Renames existing Unity assets together with their paired `.meta` files to match art source filenames,
/// preserving Unity GUIDs and importer settings, updating image pixels when changed, and backing up both
/// the old asset and old `.meta` before mutating disk.
pub fn execute_rename_with_meta(
    workspace_id: &str,
    backup_base_dir: &Path,
    config: &ExportSyncConfig,
    items: &[RenameMetaItemInput],
) -> SidecarResult<RenameMetaResult> {
    let target_root_str = config.target_root.trim();
    if target_root_str.is_empty() {
        return Err("未配置同步目标目录（targetRoot）".into());
    }
    let target_root = PathBuf::from(target_root_str);
    if !target_root.is_dir() {
        return Err(format!("目标 Unity 目录不存在: {}", target_root.display()));
    }

    let ts = Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let candidate_backup_dir = backup_base_dir
        .join(workspace_id)
        .join(format!("{ts}_rename"));
    let mut backup_created = false;

    let mut renamed_count = 0usize;
    let mut meta_renamed_count = 0usize;
    let mut content_updated_count = 0usize;
    let mut unity_meta_patched_count = 0usize;
    let mut dedup_count = 0usize;
    let mut failed_count = 0usize;
    let mut marked_synced_paths = Vec::new();
    let mut outcomes = Vec::with_capacity(items.len());

    // Detect conflicting duplicate requests in the same batch:
    // - Same old_abs -> same new_abs: dedup (rename once, mark duplicate as dedup_same_target)
    // - Same old_abs -> different new_abs, or different old_abs -> same new_abs: fail safely
    let mut planned_by_old: HashMap<String, String> = HashMap::new();
    let mut planned_by_new: HashMap<String, String> = HashMap::new();
    let mut conflicted_indices: HashSet<usize> = HashSet::new();
    for (idx, it) in items.iter().enumerate() {
        let old_k = normalize_fs_key(Path::new(it.old_target_abs_path.trim()));
        let new_k = normalize_fs_key(Path::new(it.new_target_abs_path.trim()));
        if let Some(prev_new) = planned_by_old.get(&old_k) {
            if prev_new != &new_k {
                conflicted_indices.insert(idx);
            }
        } else {
            planned_by_old.insert(old_k.clone(), new_k.clone());
        }
        if let Some(prev_old) = planned_by_new.get(&new_k) {
            if prev_old != &old_k {
                conflicted_indices.insert(idx);
            }
        } else {
            planned_by_new.insert(new_k, old_k);
        }
    }

    let mut completed_pairs: HashSet<(String, String)> = HashSet::new();

    for (idx, item) in items.iter().enumerate() {
        let old_abs = PathBuf::from(item.old_target_abs_path.trim());
        let new_abs = PathBuf::from(item.new_target_abs_path.trim());
        let src_abs = PathBuf::from(item.source_path.trim());
        let old_key = normalize_fs_key(&old_abs);
        let new_key = normalize_fs_key(&new_abs);

        if conflicted_indices.contains(&idx) {
            failed_count += 1;
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "failed".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: Some("同一批次中存在冲突的重命名目标，已拦截防止 GUID 混乱".into()),
            });
            continue;
        }

        if completed_pairs.contains(&(old_key.clone(), new_key.clone())) {
            dedup_count += 1;
            if config.auto_mark_synced {
                marked_synced_paths.push(item.rel_path.clone());
            }
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "dedup_same_target".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: None,
            });
            continue;
        }

        if !is_path_within_root(&target_root, &old_abs)
            || !is_path_within_root(&target_root, &new_abs)
        {
            failed_count += 1;
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "failed".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: Some("安全拦截：重命名路径超出配置的 targetRoot 范围".into()),
            });
            continue;
        }

        if !old_abs.is_file() {
            failed_count += 1;
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "failed".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: Some(format!("Unity 旧文件不存在: {}", old_abs.display())),
            });
            continue;
        }

        let old_meta = unity_meta_path_for(&old_abs);
        let new_meta = unity_meta_path_for(&new_abs);
        let case_only = old_key == new_key;

        if !case_only && (new_abs.exists() || new_meta.exists()) {
            failed_count += 1;
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "failed".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: Some(format!(
                    "目标路径或其 .meta 已存在，已中止以防止 GUID 冲突: {}",
                    new_abs.display()
                )),
            });
            continue;
        }

        // Backup old asset and old .meta before mutating
        if config.backup_before_overwrite {
            let rel_bak = old_abs
                .strip_prefix(&target_root)
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|_| {
                    PathBuf::from(
                        old_abs
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_else(|| "asset.bin".into()),
                    )
                });
            let bak_asset = candidate_backup_dir.join(&rel_bak);
            if let Some(p) = bak_asset.parent() {
                let _ = fs::create_dir_all(p);
            }
            if fs::copy(&old_abs, &bak_asset).is_ok() {
                backup_created = true;
            }
            if old_meta.is_file() {
                let bak_meta = unity_meta_path_for(&bak_asset);
                let _ = fs::copy(&old_meta, &bak_meta);
            }
        }

        if let Err(e) = rename_file_safely(&old_abs, &new_abs) {
            failed_count += 1;
            outcomes.push(RenameMetaItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                old_target_abs_path: item.old_target_abs_path.clone(),
                new_target_abs_path: item.new_target_abs_path.clone(),
                status: "failed".into(),
                meta_renamed: false,
                content_updated: false,
                unity_meta_patched: false,
                error: Some(e),
            });
            continue;
        }

        let mut meta_renamed = false;
        if old_meta.is_file() {
            match rename_file_safely(&old_meta, &new_meta) {
                Ok(()) => {
                    meta_renamed = true;
                    meta_renamed_count += 1;
                }
                Err(e) => {
                    // Roll back asset rename so asset and .meta never get out of sync
                    let _ = rename_file_safely(&new_abs, &old_abs);
                    failed_count += 1;
                    outcomes.push(RenameMetaItemOutcome {
                        rel_path: item.rel_path.clone(),
                        content_hash: item.content_hash.clone(),
                        old_target_abs_path: item.old_target_abs_path.clone(),
                        new_target_abs_path: item.new_target_abs_path.clone(),
                        status: "failed".into(),
                        meta_renamed: false,
                        content_updated: false,
                        unity_meta_patched: false,
                        error: Some(format!("重命名 .meta 失败（已回滚资源文件名）: {e}")),
                    });
                    continue;
                }
            }
        }

        // Update file content from source if pixels/bytes differ
        let mut content_updated = false;
        if src_abs.is_file() {
            let ext = extension_lower(&item.rel_path);
            let payload_res =
                if ext == "png" && (config.trim_transparent || config.align_multiple_of_4) {
                    process_png_for_export(
                        &src_abs,
                        config.trim_transparent,
                        config.align_multiple_of_4,
                    )
                    .map(|(b, _)| b)
                } else {
                    fs::read(&src_abs).map_err(|e| format!("读取源文件失败: {e}"))
                };
            if let Ok(payload_bytes) = payload_res {
                let same_bytes = fs::read(&new_abs)
                    .map(|existing| existing == payload_bytes)
                    .unwrap_or(false);
                if !same_bytes && fs::write(&new_abs, &payload_bytes).is_ok() {
                    content_updated = true;
                    content_updated_count += 1;
                }
            }
        }

        // Optionally patch 9-slice spriteBorder on the renamed .meta
        let mut unity_meta_patched = false;
        if config.write_unity_meta && new_meta.is_file() {
            if let Some(border) = item
                .nine_slice_override
                .or_else(|| parse_nine_slice_from_note(&item.human_note))
            {
                if let Ok(true) = write_unity_meta_sprite_border(&new_meta, border) {
                    unity_meta_patched = true;
                    unity_meta_patched_count += 1;
                }
            }
        }

        renamed_count += 1;
        completed_pairs.insert((old_key, new_key));
        if config.auto_mark_synced {
            marked_synced_paths.push(item.rel_path.clone());
        }

        outcomes.push(RenameMetaItemOutcome {
            rel_path: item.rel_path.clone(),
            content_hash: item.content_hash.clone(),
            old_target_abs_path: item.old_target_abs_path.clone(),
            new_target_abs_path: item.new_target_abs_path.clone(),
            status: "renamed".into(),
            meta_renamed,
            content_updated,
            unity_meta_patched,
            error: None,
        });
    }

    Ok(RenameMetaResult {
        workspace_id: workspace_id.to_string(),
        target_root: target_root.to_string_lossy().to_string(),
        renamed_count,
        meta_renamed_count,
        content_updated_count,
        unity_meta_patched_count,
        dedup_count,
        failed_count,
        backup_dir: if backup_created {
            Some(candidate_backup_dir.to_string_lossy().to_string())
        } else {
            None
        },
        marked_synced_paths,
        items: outcomes,
    })
}

pub fn execute_sync(
    workspace_id: &str,
    backup_base_dir: &Path,
    config: &ExportSyncConfig,
    items: &[SyncItemInput],
) -> SidecarResult<SyncExecutionResult> {
    let target_root_str = config.target_root.trim();
    if target_root_str.is_empty() {
        return Err("未配置同步目标目录（targetRoot）".into());
    }
    let target_root = PathBuf::from(target_root_str);
    fs::create_dir_all(&target_root).map_err(|e| format!("创建同步目标目录失败: {e}"))?;
    let exclude_set = compile_exclude_globs(&config.exclude_globs);

    let ts = Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let candidate_backup_dir = backup_base_dir.join(workspace_id).join(&ts);
    let mut backup_created = false;

    let mut exported_count = 0usize;
    let mut overwritten_count = 0usize;
    let mut skipped_identical_count = 0usize;
    let mut skipped_unmapped_count = 0usize;
    let mut skipped_ignored_count = 0usize;
    let mut failed_count = 0usize;
    let mut unity_meta_updated_count = 0usize;
    let mut marked_synced_paths = Vec::new();
    let mut outcomes = Vec::with_capacity(items.len());

    for item in items {
        let (target_rel, matched) =
            resolve_target_rel_path_with_match(&item.rel_path, &config.mappings, config.flat);
        if config.only_mapped && !matched {
            skipped_unmapped_count += 1;
            continue;
        }
        if should_ignore_rel_path(&item.rel_path, config.skip_non_ascii, &exclude_set) {
            skipped_ignored_count += 1;
            continue;
        }

        let target_abs = target_root.join(target_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let target_abs_str = target_abs.to_string_lossy().to_string();

        if !item.source_path.is_file() {
            failed_count += 1;
            outcomes.push(SyncItemOutcome {
                rel_path: item.rel_path.clone(),
                content_hash: item.content_hash.clone(),
                target_abs_path: target_abs_str,
                status: "failed".into(),
                unity_meta_updated: false,
                trimmed_or_padded: false,
                error: Some(format!("源文件不存在: {}", item.source_path.display())),
            });
            continue;
        }

        let ext = extension_lower(&item.rel_path);
        let (payload_bytes, modified_png) =
            if ext == "png" && (config.trim_transparent || config.align_multiple_of_4) {
                match process_png_for_export(
                    &item.source_path,
                    config.trim_transparent,
                    config.align_multiple_of_4,
                ) {
                    Ok(v) => v,
                    Err(e) => {
                        failed_count += 1;
                        outcomes.push(SyncItemOutcome {
                            rel_path: item.rel_path.clone(),
                            content_hash: item.content_hash.clone(),
                            target_abs_path: target_abs_str,
                            status: "failed".into(),
                            unity_meta_updated: false,
                            trimmed_or_padded: false,
                            error: Some(e),
                        });
                        continue;
                    }
                }
            } else {
                match fs::read(&item.source_path) {
                    Ok(b) => (b, false),
                    Err(e) => {
                        failed_count += 1;
                        outcomes.push(SyncItemOutcome {
                            rel_path: item.rel_path.clone(),
                            content_hash: item.content_hash.clone(),
                            target_abs_path: target_abs_str,
                            status: "failed".into(),
                            unity_meta_updated: false,
                            trimmed_or_padded: false,
                            error: Some(e.to_string()),
                        });
                        continue;
                    }
                }
            };

        let mut existed = false;
        let mut identical = false;
        if target_abs.is_file() {
            existed = true;
            if let Ok(existing_bytes) = fs::read(&target_abs) {
                if existing_bytes == payload_bytes {
                    identical = true;
                }
            }
        }

        let mut item_status = if identical {
            skipped_identical_count += 1;
            "skipped_identical".to_string()
        } else {
            if existed && config.backup_before_overwrite {
                let bak_dst = candidate_backup_dir
                    .join(target_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
                if let Some(p) = bak_dst.parent() {
                    let _ = fs::create_dir_all(p);
                }
                if fs::copy(&target_abs, &bak_dst).is_ok() {
                    backup_created = true;
                }
            }

            if let Some(parent) = target_abs.parent() {
                if let Err(e) = fs::create_dir_all(parent) {
                    failed_count += 1;
                    outcomes.push(SyncItemOutcome {
                        rel_path: item.rel_path.clone(),
                        content_hash: item.content_hash.clone(),
                        target_abs_path: target_abs_str,
                        status: "failed".into(),
                        unity_meta_updated: false,
                        trimmed_or_padded: modified_png,
                        error: Some(e.to_string()),
                    });
                    continue;
                }
            }

            if let Err(e) = fs::write(&target_abs, &payload_bytes) {
                failed_count += 1;
                outcomes.push(SyncItemOutcome {
                    rel_path: item.rel_path.clone(),
                    content_hash: item.content_hash.clone(),
                    target_abs_path: target_abs_str,
                    status: "failed".into(),
                    unity_meta_updated: false,
                    trimmed_or_padded: modified_png,
                    error: Some(e.to_string()),
                });
                continue;
            }

            if existed {
                overwritten_count += 1;
                "overwritten".to_string()
            } else {
                exported_count += 1;
                "exported".to_string()
            }
        };

        let mut meta_updated = false;
        if config.write_unity_meta {
            if let Some(border) = item
                .nine_slice_override
                .or_else(|| parse_nine_slice_from_note(&item.human_note))
            {
                let meta_path = unity_meta_path_for(&target_abs);
                match write_unity_meta_sprite_border(&meta_path, border) {
                    Ok(true) => {
                        meta_updated = true;
                        unity_meta_updated_count += 1;
                    }
                    Ok(false) => {}
                    Err(e) => {
                        item_status = format!("{item_status}_meta_err");
                        outcomes.push(SyncItemOutcome {
                            rel_path: item.rel_path.clone(),
                            content_hash: item.content_hash.clone(),
                            target_abs_path: target_abs_str,
                            status: item_status,
                            unity_meta_updated: false,
                            trimmed_or_padded: modified_png,
                            error: Some(format!("Unity .meta 回写失败: {e}")),
                        });
                        continue;
                    }
                }
            }
        }

        if config.auto_mark_synced {
            marked_synced_paths.push(item.rel_path.clone());
        }

        outcomes.push(SyncItemOutcome {
            rel_path: item.rel_path.clone(),
            content_hash: item.content_hash.clone(),
            target_abs_path: target_abs_str,
            status: item_status,
            unity_meta_updated: meta_updated,
            trimmed_or_padded: modified_png,
            error: None,
        });
    }

    Ok(SyncExecutionResult {
        workspace_id: workspace_id.to_string(),
        target_root: target_root.to_string_lossy().to_string(),
        exported_count,
        overwritten_count,
        skipped_identical_count,
        skipped_unmapped_count,
        skipped_ignored_count,
        failed_count,
        unity_meta_updated_count,
        backup_dir: if backup_created {
            Some(candidate_backup_dir.to_string_lossy().to_string())
        } else {
            None
        },
        marked_synced_paths,
        items: outcomes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn sync_trim_align4_and_unity_meta_writeback() {
        let tmp = std::env::temp_dir().join(format!("vexel_unity_sync_test_{}", Uuid::new_v4()));
        let src_dir = tmp.join("src");
        let dst_dir = tmp.join("unity_assets");
        let bak_dir = tmp.join("backups");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(dst_dir.join("UI")).unwrap();

        let src_png = src_dir.join("btn.png");
        let mut img = RgbaImage::from_pixel(30, 30, Rgba([0, 0, 0, 0]));
        for y in 10..15 {
            for x in 10..15 {
                img.put_pixel(x, y, Rgba([20, 120, 255, 255]));
            }
        }
        img.save(&src_png).unwrap();

        let dst_meta = dst_dir.join("UI").join("btn.png.meta");
        fs::write(
            &dst_meta,
            "fileFormatVersion: 2\nTextureImporter:\n  spriteBorder: {x: 0, y: 0, z: 0, w: 0}\n",
        )
        .unwrap();

        let cfg = ExportSyncConfig {
            target_root: dst_dir.to_string_lossy().to_string(),
            mappings: vec![PathMappingRule {
                source_prefix: "raw".into(),
                target_prefix: "UI".into(),
            }],
            only_mapped: true,
            skip_non_ascii: true,
            exclude_globs: default_exclude_globs(),
            flat: false,
            trim_transparent: true,
            align_multiple_of_4: true,
            write_unity_meta: true,
            backup_before_overwrite: true,
            auto_mark_synced: true,
            notify_webhook: false,
        };

        let items = vec![SyncItemInput {
            rel_path: "raw/btn.png".into(),
            source_path: src_png,
            content_hash: "sha_1".into(),
            human_note: "[9-Slice Unity L=12 B=14 R=12 T=16]".into(),
            nine_slice_override: None,
        }];

        let res = execute_sync("ws_1", &bak_dir, &cfg, &items).unwrap();
        assert_eq!(res.exported_count, 1);
        assert_eq!(res.unity_meta_updated_count, 1);

        let out_img = image::open(dst_dir.join("UI/btn.png")).unwrap();
        assert_eq!(out_img.dimensions(), (8, 8));

        let meta_txt = fs::read_to_string(&dst_meta).unwrap();
        assert!(meta_txt.contains("spriteBorder: {x: 12, y: 14, z: 12, w: 16}"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sync_filters_unmapped_non_ascii_and_exclude_globs() {
        let tmp = std::env::temp_dir().join(format!("vexel_unity_filter_test_{}", Uuid::new_v4()));
        let src_dir = tmp.join("src");
        let dst_dir = tmp.join("unity_assets");
        let bak_dir = tmp.join("backups");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let dummy = src_dir.join("dummy.png");
        RgbaImage::from_pixel(4, 4, Rgba([255, 0, 0, 255]))
            .save(&dummy)
            .unwrap();

        let cfg = ExportSyncConfig {
            target_root: dst_dir.to_string_lossy().to_string(),
            mappings: vec![PathMappingRule {
                source_prefix: "home".into(),
                target_prefix: "Textures/UI/Main/Home".into(),
            }],
            only_mapped: true,
            skip_non_ascii: true,
            exclude_globs: vec!["**/*temporary*".into(), "*.psd".into()],
            ..ExportSyncConfig::default()
        };

        let make_item = |rel: &str| SyncItemInput {
            rel_path: rel.into(),
            source_path: dummy.clone(),
            content_hash: "h".into(),
            human_note: String::new(),
            nine_slice_override: None,
        };

        let items = vec![
            make_item("home/home_btn_ok.png"),
            make_item("home/主界面效果图.png"),
            make_item("home/home_temporary_icon.png"),
            make_item("home/home_layout.PSD"),
            make_item("gacha/gacha_btn.png"),
        ];

        let prev = preview_sync("ws_f", &cfg, &items).unwrap();
        assert_eq!(prev.total_items, 1);
        assert_eq!(prev.new_count, 1);
        assert_eq!(prev.overwrite_count, 0);
        assert_eq!(prev.identical_count, 0);
        assert_eq!(prev.skipped_unmapped_count, 1);
        assert_eq!(prev.skipped_ignored_count, 3);
        assert_eq!(prev.items[0].change_kind, "new");

        let exec = execute_sync("ws_f", &bak_dir, &cfg, &items).unwrap();
        assert_eq!(exec.exported_count, 1);

        let prev2 = preview_sync("ws_f", &cfg, &items).unwrap();
        assert_eq!(prev2.identical_count, 1);
        assert_eq!(prev2.items[0].change_kind, "identical");

        RgbaImage::from_pixel(4, 4, Rgba([0, 255, 0, 255]))
            .save(dst_dir.join("Textures/UI/Main/Home/home_btn_ok.png"))
            .unwrap();
        let prev3 = preview_sync("ws_f", &cfg, &items).unwrap();
        assert_eq!(prev3.overwrite_count, 1);
        assert_eq!(prev3.items[0].change_kind, "overwrite");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn preview_detects_renames_moves_fuzzy_typos_and_synthesizes_wildcard_mappings() {
        let tmp = std::env::temp_dir().join(format!("vexel_unity_rename_test_{}", Uuid::new_v4()));
        let src_dir = tmp.join("src");
        let dst_dir = tmp.join("unity_assets");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(dst_dir.join("Textures/UI/CharacterScreen")).unwrap();
        fs::create_dir_all(dst_dir.join("Textures/UI/Match")).unwrap();
        fs::create_dir_all(dst_dir.join("Fonts/Bitmap/Match/BattleBombNum")).unwrap();

        let save_png = |path: PathBuf, color: [u8; 4]| {
            RgbaImage::from_pixel(8, 8, Rgba(color)).save(&path).unwrap();
            path
        };

        // 1. Prefix renamed batch: growth_voice_* -> character_voice_*
        let s_v1 = save_png(src_dir.join("gv1.png"), [10, 20, 30, 255]);
        let s_v2 = save_png(src_dir.join("gv2.png"), [11, 21, 31, 255]);
        fs::copy(
            &s_v1,
            dst_dir.join("Textures/UI/CharacterScreen/character_voice_panel_header.png"),
        )
        .unwrap();
        fs::copy(
            &s_v2,
            dst_dir.join("Textures/UI/CharacterScreen/character_voice_btn_bg.png"),
        )
        .unwrap();

        // 2. Moved batch: battle/battle_num_boom_* -> Fonts/Bitmap/Match/BattleBombNum
        let s_b1 = save_png(src_dir.join("b1.png"), [40, 50, 60, 255]);
        let s_b2 = save_png(src_dir.join("b2.png"), [41, 51, 61, 255]);
        fs::copy(
            &s_b1,
            dst_dir.join("Fonts/Bitmap/Match/BattleBombNum/battle_num_boom_2.png"),
        )
        .unwrap();
        fs::copy(
            &s_b2,
            dst_dir.join("Fonts/Bitmap/Match/BattleBombNum/battle_num_boom_3.png"),
        )
        .unwrap();

        // 3. Edited typo file (different bytes, Levenshtein dist = 1 in same target dir)
        let s_typo = save_png(src_dir.join("typo.png"), [99, 10, 10, 255]);
        save_png(
            dst_dir.join("Textures/UI/CharacterScreen/character_frame_avatar_effect_selected.png"),
            [10, 99, 10, 255],
        );

        let mut cfg = ExportSyncConfig {
            target_root: dst_dir.to_string_lossy().to_string(),
            mappings: vec![
                PathMappingRule {
                    source_prefix: "character-all/voice".into(),
                    target_prefix: "Textures/UI/CharacterScreen".into(),
                },
                PathMappingRule {
                    source_prefix: "character-all/character".into(),
                    target_prefix: "Textures/UI/CharacterScreen".into(),
                },
                PathMappingRule {
                    source_prefix: "battle".into(),
                    target_prefix: "Textures/UI/Match".into(),
                },
            ],
            ..ExportSyncConfig::default()
        };

        let mk = |rel: &str, p: &Path| SyncItemInput {
            rel_path: rel.into(),
            source_path: p.to_path_buf(),
            content_hash: "h".into(),
            human_note: String::new(),
            nine_slice_override: None,
        };
        let items = vec![
            mk("character-all/voice/growth_voice_panel_header.png", &s_v1),
            mk("character-all/voice/growth_voice_btn_bg.png", &s_v2),
            mk("battle/battle_num_boom_2.png", &s_b1),
            mk("battle/battle_num_boom_3.png", &s_b2),
            mk(
                "character-all/character/character_framl_avatar_effect_selected.png",
                &s_typo,
            ),
        ];

        let prev = preview_sync("ws_r", &cfg, &items).unwrap();
        assert_eq!(prev.rename_count, 3); // 2 growth_voice + 1 framl typo
        assert_eq!(prev.moved_count, 2);  // 2 battle_num_boom moved to Fonts
        assert_eq!(prev.rename_candidate_count, 5);
        assert_eq!(prev.new_count, 0);
        // Only directory-location moves generate suggestedMappings — filename mismatches NEVER become rename mappings!
        assert_eq!(prev.suggested_mappings.len(), 1);
        assert_eq!(prev.suggested_mappings[0].source_prefix, "battle/battle_num_boom_*");
        assert_eq!(
            prev.suggested_mappings[0].target_prefix,
            "Fonts/Bitmap/Match/BattleBombNum"
        );

        // Create paired .meta files for the Unity voice assets and verify paired rename preserves GUID
        let old_v1 = dst_dir.join("Textures/UI/CharacterScreen/character_voice_panel_header.png");
        let old_v1_meta = dst_dir.join("Textures/UI/CharacterScreen/character_voice_panel_header.png.meta");
        fs::write(&old_v1_meta, "fileFormatVersion: 2\nguid: 1111222233334444\nTextureImporter:\n  spriteBorder: {x: 0, y: 0, z: 0, w: 0}\n").unwrap();

        let v1_item = prev
            .items
            .iter()
            .find(|i| i.rel_path.ends_with("growth_voice_panel_header.png"))
            .unwrap();
        assert_eq!(v1_item.change_kind, "rename_unity");

        let bak_dir = tmp.join("backups");
        let ren_res = execute_rename_with_meta(
            "ws_r",
            &bak_dir,
            &cfg,
            &[RenameMetaItemInput {
                rel_path: v1_item.rel_path.clone(),
                source_path: v1_item.source_path.clone(),
                old_target_abs_path: v1_item.rename_candidates[0].target_abs_path.clone(),
                new_target_abs_path: v1_item.target_abs_path.clone(),
                content_hash: "h".into(),
                human_note: "[9-Slice Unity L=4 B=5 R=6 T=7]".into(),
                nine_slice_override: None,
            }],
        )
        .unwrap();
        assert_eq!(ren_res.renamed_count, 1);
        assert_eq!(ren_res.meta_renamed_count, 1);
        assert_eq!(ren_res.unity_meta_patched_count, 1);
        assert!(!old_v1.exists());
        assert!(!old_v1_meta.exists());
        let new_v1 = dst_dir.join("Textures/UI/CharacterScreen/growth_voice_panel_header.png");
        let new_v1_meta = dst_dir.join("Textures/UI/CharacterScreen/growth_voice_panel_header.png.meta");
        assert!(new_v1.is_file());
        let meta_after = fs::read_to_string(&new_v1_meta).unwrap();
        assert!(meta_after.contains("guid: 1111222233334444"));
        assert!(meta_after.contains("spriteBorder: {x: 4, y: 5, z: 6, w: 7}"));

        // Adopt directory move mapping and re-preview -> moved items + renamed v1 all become identical!
        for s in &prev.suggested_mappings {
            cfg.mappings.push(PathMappingRule {
                source_prefix: s.source_prefix.clone(),
                target_prefix: s.target_prefix.clone(),
            });
        }
        let prev_after = preview_sync("ws_r", &cfg, &items).unwrap();
        assert_eq!(prev_after.identical_count, 3); // 2 moved + 1 renamed v1
        assert_eq!(prev_after.moved_count, 0);
        assert_eq!(prev_after.rename_count, 2); // remaining v2 + framl typo

        let _ = fs::remove_dir_all(&tmp);
    }
}
