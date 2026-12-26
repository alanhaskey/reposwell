//! User-triggered optional engine discovery and one-click installation.
//!
//! Managed installs stay inside the app data directory. They never change the
//! user's global npm prefix, PATH, Codex login or DSH profile. Detection first
//! honors an explicit setting, then common system locations, then our managed
//! directory; installation is always an explicit button click.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::process::Command;

const DSH_PACKAGE_VERSION: &str = "0.3.0-rc.4";
const NODE_VERSION: &str = "26.15.1";
const CODEX_RELEASE: &str = "https://api.github.com/repos/openai/codex/releases/latest";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(1800);

fn data_root(app: &App) -> PathBuf {
    let db = app.db.database_path();
    if db == Path::new(":memory:") {
        std::env::temp_dir().join("reposwell-engines")
    } else {
        db.parent().unwrap_or_else(|| Path::new(".")).to_path_buf()
    }
}
fn managed_root(app: &App) -> PathBuf {
    data_root(app).join("engines")
}
fn manifest(dir: &Path) -> Option<Value> {
    let text = fs::read_to_string(dir.join("install.json")).ok()?;
    serde_json::from_str(&text).ok()
}
fn write_manifest(dir: &Path, value: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| "无法写入安装记录")?;
    fs::write(dir.join("install.json"), bytes).map_err(|_| "无法写入安装记录".to_string())
}

pub(super) fn managed_codex(app: &App) -> Option<PathBuf> {
    let dir = managed_root(app).join("codex");
    let info = manifest(&dir)?;
    let name = text(&info, "file");
    if name.is_empty() || name.contains('/') || name.contains('\\') {
        return None;
    }
    let path = dir.join(name);
    path.is_file().then_some(path)
}

pub(super) fn managed_dsh(app: &App) -> Option<(PathBuf, PathBuf)> {
    let dir = managed_root(app).join("dsh");
    let info = manifest(&dir)?;
    let node = dir.join(text(&info, "node"));
    let bin = dir.join(text(&info, "bin"));
    (node.is_file() && bin.is_file()).then_some((node, bin))
}

pub(super) fn managed_version(app: &App, engine: &str) -> Option<String> {
    let info = manifest(&managed_root(app).join(engine))?;
    let version = text(&info, "version");
    (!version.is_empty()).then(|| version.to_owned())
}

fn push_dir(out: &mut Vec<PathBuf>, path: PathBuf) {
    if !out.contains(&path) {
        out.push(path);
    }
}

fn push_version_dirs(root: &Path, suffix: &str, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path().join(suffix);
        if dir.is_dir() {
            push_dir(out, dir);
        }
    }
}

/// Dirs checked when the app was started from the Dock/Start menu with a small
/// inherited PATH. npm, pnpm, nvm, fnm, standalone Codex and the usual Windows
/// install locations are all covered here.
pub(super) fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = platform::home_dir() {
        for part in [
            ".local/bin",
            ".bun/bin",
            ".volta/bin",
            ".cargo/bin",
            ".codex/bin",
            ".codex/packages/standalone/releases",
            ".nvm/versions/node",
            ".local/share/fnm/node-versions",
        ] {
            let dir = home.join(part);
            if part.ends_with("releases") {
                push_version_dirs(&dir, "bin", &mut dirs);
            } else if part.ends_with("node") || part.ends_with("node-versions") {
                for child in fs::read_dir(&dir).into_iter().flatten().flatten() {
                    let path = child.path();
                    for suffix in ["bin", "installation/bin"] {
                        let candidate = path.join(suffix);
                        if candidate.is_dir() {
                            push_dir(&mut dirs, candidate);
                        }
                    }
                }
            } else if dir.is_dir() {
                push_dir(&mut dirs, dir);
            }
        }
        if let Ok(entries) = fs::read_dir(home.join(".codex/packages/standalone/releases")) {
            for entry in entries.flatten() {
                let bin = entry.path().join("bin");
                if bin.is_dir() {
                    push_dir(&mut dirs, bin);
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            for part in [".npm-global/bin", "Library/pnpm"] {
                let dir = home.join(part);
                if dir.is_dir() {
                    push_dir(&mut dirs, dir);
                }
            }
        }
        #[cfg(target_os = "linux")]
        {
            let dir = home.join(".local/share/pnpm");
            if dir.is_dir() {
                push_dir(&mut dirs, dir);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            let local = PathBuf::from(local);
            for part in [
                "Programs/OpenAI/Codex/bin",
                "OpenAI/Codex/bin",
                "Programs/OpenAI/Codex",
                "Programs/DSH NEXT",
                "Programs/DeepSeek Harness",
                "Programs/DSH Forge",
                "Programs/nodejs",
                "pnpm",
                "Microsoft/WinGet/Links",
            ] {
                let dir = local.join(part);
                if dir.is_dir() {
                    push_dir(&mut dirs, dir);
                }
            }
            let programs = local.join("Programs");
            if let Ok(entries) = fs::read_dir(&programs) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if name.contains("dsh") || name.contains("deepseek") || name.contains("harness")
                    {
                        push_dir(&mut dirs, entry.path());
                    }
                }
            }
            for part in [
                "OpenAI/Codex/packages/standalone/releases",
                "Codex/packages/standalone/releases",
            ] {
                push_version_dirs(&local.join(part), "bin", &mut dirs);
            }
        }
        if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
            let appdata = PathBuf::from(appdata);
            for part in ["npm", "nvm", "pnpm"] {
                let dir = appdata.join(part);
                if dir.is_dir() {
                    push_dir(&mut dirs, dir);
                }
            }
            if let Ok(entries) = fs::read_dir(appdata.join("nvm")) {
                for entry in entries.flatten() {
                    let dir = entry.path();
                    if dir.join("node.exe").is_file() {
                        push_dir(&mut dirs, dir);
                    }
                }
            }
        }
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(root) = std::env::var_os(var).filter(|v| !v.is_empty()) {
                let root = PathBuf::from(root);
                for part in [
                    "OpenAI/Codex/bin",
                    "OpenAI/Codex",
                    "DeepSeek Harness",
                    "DSH NEXT",
                    "DSH Forge",
                    "nodejs",
                ] {
                    let dir = root.join(part);
                    if dir.is_dir() {
                        push_dir(&mut dirs, dir);
                    }
                }
            }
        }
        if let Some(root) = std::env::var_os("NVM_SYMLINK").filter(|v| !v.is_empty()) {
            push_dir(&mut dirs, PathBuf::from(root));
        }
    }
    #[cfg(target_os = "macos")]
    {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"] {
            push_dir(&mut dirs, PathBuf::from(dir));
        }
    }
    #[cfg(target_os = "linux")]
    {
        for dir in [
            "/usr/local/bin",
            "/usr/bin",
            "/snap/bin",
            "/var/lib/flatpak/exports/bin",
            "/home/linuxbrew/.linuxbrew/bin",
        ] {
            push_dir(&mut dirs, PathBuf::from(dir));
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            push_dir(&mut dirs, dir);
        }
    }
    dirs
}

#[derive(Clone)]
pub(super) struct DshDesktopRunner {
    pub(super) program: PathBuf,
    pub(super) prefix: Vec<std::ffi::OsString>,
    pub(super) electron: bool,
}

fn path_parts(root: &Path, parts: &[&str]) -> PathBuf {
    let mut path = root.to_path_buf();
    for part in parts {
        path.push(part);
    }
    path
}

/// Read only the asar JSON header to find out which DSH entry layout an app
/// actually carries. DSH NEXT keeps `node_modules/@deepseek-ai/dsh/lib/bin.js`;
/// DeepSeek Harness Desktop ships `app.asar/dsh/.../dsh-desktop-host/lib/cli.js`.
fn asar_has(archive: &Path, parts: &[&str]) -> bool {
    let Ok(mut file) = fs::File::open(archive) else {
        return false;
    };
    let mut head = [0u8; 16];
    if file.read_exact(&mut head).is_err() {
        return false;
    }
    let size = u32::from_le_bytes([head[12], head[13], head[14], head[15]]) as usize;
    if size == 0 || size > 64 * 1024 * 1024 {
        return false;
    }
    let mut header = vec![0u8; size];
    if file.read_exact(&mut header).is_err() {
        return false;
    }
    let Ok(json) = serde_json::from_slice::<Value>(&header) else {
        return false;
    };
    let mut node = &json;
    for part in parts {
        node = &node["files"][*part];
        if node.is_null() {
            return false;
        }
    }
    node.is_object()
}

fn desktop_dsh_prefix(archive: &Path) -> Option<Vec<std::ffi::OsString>> {
    let is_asar = archive
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("asar"));
    if !is_asar || !archive.is_file() {
        return None;
    }
    let next = ["node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"];
    if asar_has(archive, &next) {
        return Some(vec![path_parts(archive, &next).into_os_string()]);
    }
    for parts in [
        &[
            "dsh",
            "node_modules",
            "@deepseek-ai",
            "dsh-desktop-host",
            "lib",
            "cli.js",
        ][..],
        &[
            "node_modules",
            "@deepseek-ai",
            "dsh-desktop-host",
            "lib",
            "cli.js",
        ][..],
    ] {
        if asar_has(archive, parts) {
            return Some(vec![
                std::ffi::OsString::from("--expose-internals"),
                path_parts(archive, parts).into_os_string(),
            ]);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn desktop_app_paths(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let name = dir.file_name()?.to_string_lossy();
    let stem = name.strip_suffix(".app")?;
    let resources = dir.join("Contents").join("Resources");
    let asar = resources.join("app.asar");
    if !asar.is_file() {
        return None;
    }
    let macos = dir.join("Contents").join("MacOS");
    let preferred = macos.join(stem);
    if preferred.is_file() {
        return Some((preferred, asar));
    }
    let entries = fs::read_dir(macos).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            return Some((path, asar));
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn desktop_app_paths(dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let asar = dir.join("resources").join("app.asar");
    if !asar.is_file() {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut fallback = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file()
            || !path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            continue;
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if ["unins", "crash", "helper", "update", "elevate"]
            .iter()
            .any(|part| name.contains(part))
        {
            continue;
        }
        if name.contains("dsh") || name.contains("deepseek") || name.contains("harness") {
            return Some((path, asar));
        }
        fallback.get_or_insert(path);
    }
    fallback.map(|path| (path, asar))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn desktop_app_paths(_dir: &Path) -> Option<(PathBuf, PathBuf)> {
    None
}

#[cfg(target_os = "macos")]
fn desktop_dsh_wrapper(dir: &Path) -> Option<PathBuf> {
    let wrapper = dir
        .join("Contents")
        .join("Resources")
        .join("runtime")
        .join("cli")
        .join("bin")
        .join("dsh");
    wrapper.is_file().then_some(wrapper)
}

#[cfg(target_os = "windows")]
fn desktop_dsh_wrapper(dir: &Path) -> Option<PathBuf> {
    let wrapper = dir
        .join("resources")
        .join("runtime")
        .join("cli")
        .join("bin")
        .join("dsh.cmd");
    wrapper.is_file().then_some(wrapper)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn desktop_dsh_wrapper(_dir: &Path) -> Option<PathBuf> {
    None
}

fn desktop_dsh_runner(dir: &Path) -> Option<DshDesktopRunner> {
    if let Some((executable, archive)) = desktop_app_paths(dir) {
        if let Some(prefix) = desktop_dsh_prefix(&archive) {
            return Some(DshDesktopRunner {
                program: executable,
                prefix,
                electron: true,
            });
        }
    }
    // Official DeepSeek Harness Desktop ships its own launcher, which reuses
    // the installed Electron and bundled runtime. Use it when the asar layout
    // is newer or otherwise unknown to the direct entry checks above.
    desktop_dsh_wrapper(dir).map(|program| DshDesktopRunner {
        program,
        prefix: Vec::new(),
        electron: false,
    })
}

fn desktop_dsh_priority(name: &str) -> u8 {
    if name.contains("dsh next") {
        0
    } else if name.contains("dsh forge") {
        1
    } else if name.contains("deepseek harness") {
        2
    } else {
        3
    }
}

/// Installed DSH desktop builds use different product names and directories
/// on Windows (DSH NEXT, DeepSeek Harness, DSH Forge, ...). Search the common
/// install roots by name and only return apps whose layout can actually run
/// the DSH CLI.
pub(super) fn dsh_desktop_apps() -> Vec<DshDesktopRunner> {
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        roots.push(PathBuf::from("/Applications"));
        if let Some(home) = platform::home_dir() {
            roots.push(home.join("Applications"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            roots.push(PathBuf::from(local).join("Programs"));
        }
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(root) = std::env::var_os(var).filter(|v| !v.is_empty()) {
                roots.push(PathBuf::from(root));
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Some(home) = platform::home_dir() {
            roots.push(home.join("Applications"));
            roots.push(home.join(".local/share/applications"));
        }
    }
    let mut seen = HashSet::new();
    let mut candidates: Vec<(u8, String, PathBuf)> = Vec::new();
    let mut found = Vec::new();
    for root in roots {
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !seen.insert(dir.clone()) {
                continue;
            }
            let name = dir
                .file_name()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if !(name.contains("dsh") || name.contains("harness") || name.contains("deepseek")) {
                continue;
            }
            let priority = desktop_dsh_priority(&name);
            candidates.push((priority, name, dir));
        }
    }
    candidates.sort();
    for (_, _, dir) in candidates {
        if let Some(runner) = desktop_dsh_runner(&dir) {
            found.push(runner);
            if found.len() >= 3 {
                break;
            }
        }
    }
    found
}

fn codex_asset_name_for(os: &str, arch: &str) -> Option<String> {
    let (platform, windows) = match (os, arch) {
        ("macos", "aarch64") => ("aarch64-apple-darwin", false),
        ("macos", "x86_64") => ("x86_64-apple-darwin", false),
        ("linux", "x86_64") => ("x86_64-unknown-linux-musl", false),
        ("linux", "aarch64") => ("aarch64-unknown-linux-musl", false),
        ("windows", "x86_64") => ("x86_64-pc-windows-msvc", true),
        ("windows", "aarch64") => ("aarch64-pc-windows-msvc", true),
        _ => return None,
    };
    Some(if windows {
        format!("codex-{platform}.exe.tar.gz")
    } else {
        format!("codex-{platform}.tar.gz")
    })
}

fn codex_asset_name() -> Option<String> {
    codex_asset_name_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn node_archive_name_for(os: &str, arch: &str) -> Option<String> {
    let (platform, zip) = match (os, arch) {
        ("macos", "aarch64") => ("darwin-arm64", false),
        ("macos", "x86_64") => ("darwin-x64", false),
        ("linux", "x86_64") => ("linux-x64", false),
        ("linux", "aarch64") => ("linux-arm64", false),
        ("windows", "x86_64") => ("win-x64", true),
        ("windows", "aarch64") => ("win-arm64", true),
        _ => return None,
    };
    Some(format!(
        "node-v{NODE_VERSION}-{platform}.{}",
        if zip { "zip" } else { "tar.gz" }
    ))
}

fn node_archive_name() -> Option<String> {
    node_archive_name_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn shasum_for(list: &str, file: &str) -> Option<String> {
    for line in list.lines() {
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let Some(name) = parts.next() else { continue };
        if name.trim_start_matches('*') == file && hash.len() == 64 {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn allowed_host(url: &reqwest::Url, hosts: &[&str]) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            hosts
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(host))
        })
}

async fn get_following(
    app: &App,
    url: &str,
    hosts: &[&str],
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    let mut url = reqwest::Url::parse(url).map_err(|_| "下载地址无效")?;
    for _ in 0..6 {
        if !allowed_host(&url, hosts) {
            return Err("下载来源不受支持".into());
        }
        let response = app
            .http
            .get(url.clone())
            .timeout(timeout)
            .send()
            .await
            .map_err(|_| "连接下载服务失败，请检查网络后重试".to_string())?;
        if response.status().is_success() {
            return Ok(response);
        }
        if response.status().is_redirection() {
            let next = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| url.join(value).ok())
                .ok_or("下载地址无效")?;
            url = next;
            continue;
        }
        let status = response.status().as_u16();
        return Err(match status {
            403 | 429 => format!("下载服务暂时不可用（{status}），请稍后重试"),
            _ => format!("下载失败（{status}），请稍后重试"),
        });
    }
    Err("下载重定向过多".into())
}

async fn fetch_text(app: &App, url: &str, hosts: &[&str], limit: usize) -> Result<String, String> {
    let response = get_following(app, url, hosts, Duration::from_secs(30)).await?;
    let bytes = limited(response, limit).await?;
    String::from_utf8(bytes).map_err(|_| "下载校验信息格式异常".into())
}

async fn download_file(
    app: &App,
    url: &str,
    hosts: &[&str],
    dest: &Path,
    expected_size: Option<u64>,
    expected_sha: Option<&str>,
    label: &str,
    progress: &impl Fn(&str, &str, u64, u64),
) -> Result<(), String> {
    let response = get_following(app, url, hosts, DOWNLOAD_TIMEOUT).await?;
    let total = expected_size.or(response.content_length());
    let mut file = File::create(dest).map_err(|_| "无法写入下载文件")?;
    let mut sha = Sha256::new();
    let mut received = 0u64;
    let mut tick = Instant::now();
    progress(
        "downloading",
        &format!("正在下载 {label}…"),
        0,
        total.unwrap_or(0),
    );
    let mut response = response;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "下载中断，请重试".to_string())?
    {
        received += chunk.len() as u64;
        if expected_size.is_some_and(|size| received > size) {
            return Err("下载文件大小不符，请重试".into());
        }
        sha.update(&chunk);
        file.write_all(&chunk).map_err(|_| "写入下载文件失败")?;
        if tick.elapsed() >= Duration::from_millis(120) {
            progress(
                "downloading",
                &format!("正在下载 {label}…"),
                received,
                total.unwrap_or(0),
            );
            tick = Instant::now();
        }
    }
    if received == 0 {
        return Err("下载文件为空，请重试".into());
    }
    if expected_size.is_some_and(|size| received != size) {
        return Err("下载文件大小不符，请重试".into());
    }
    if let Some(expected) = expected_sha {
        if format!("{:x}", sha.finalize()) != expected {
            return Err("下载校验失败，已停止安装".into());
        }
    }
    file.flush().map_err(|_| "写入下载文件失败")?;
    file.sync_all().map_err(|_| "写入下载文件失败")?;
    progress(
        "verifying",
        &format!("正在校验 {label}…"),
        received,
        total.unwrap_or(0),
    );
    Ok(())
}

fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|_| "无法读取下载包")?;
    let gzip = flate2::read::GzDecoder::new(BufReader::new(file));
    let mut tar = tar::Archive::new(gzip);
    tar.set_preserve_permissions(true);
    tar.unpack(dest).map_err(|_| "解压下载包失败".to_string())
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn extract_zip(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|_| "无法读取下载包")?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "无法读取下载包")?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| "解压下载包失败")?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let out = dest.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|_| "解压下载包失败")?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|_| "解压下载包失败")?;
        }
        let mut target = File::create(&out).map_err(|_| "解压下载包失败")?;
        std::io::copy(&mut entry, &mut target).map_err(|_| "解压下载包失败")?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&out, fs::Permissions::from_mode(mode));
        }
    }
    Ok(())
}

fn extract_archive(archive: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|_| "无法创建解压目录")?;
    let name = archive
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if name.to_ascii_lowercase().ends_with(".zip") {
        extract_zip(archive, dest)
    } else {
        extract_tar_gz(archive, dest)
    }
}

fn find_named_file(root: &Path, names: &[&str], depth: usize) -> Option<PathBuf> {
    if depth > 6 {
        return None;
    }
    let entries = fs::read_dir(root).ok()?;
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).ok()?;
        if meta.is_dir() {
            dirs.push(path);
        } else if meta.is_file()
            && path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|name| names.iter().any(|wanted| wanted.eq_ignore_ascii_case(name)))
        {
            return Some(path);
        }
    }
    for dir in dirs {
        if let Some(found) = find_named_file(&dir, names, depth + 1) {
            return Some(found);
        }
    }
    None
}

fn extract_codex_archive(archive: &Path, dest: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(dest).map_err(|_| "无法创建解压目录")?;
    let file = File::open(archive).map_err(|_| "无法读取 Codex 下载包")?;
    let gzip = flate2::read::GzDecoder::new(BufReader::new(file));
    let mut tar = tar::Archive::new(gzip);
    let name = if cfg!(target_os = "windows") {
        "codex.exe"
    } else {
        "codex"
    };
    let target = dest.join(name);
    let mut wrote = false;
    for entry in tar
        .entries()
        .map_err(|error| format!("解压 Codex 下载包失败：{error}"))?
    {
        let mut entry = entry.map_err(|error| format!("解压 Codex 下载包失败：{error}"))?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let mut file = File::create(&target).map_err(|_| "解压 Codex 下载包失败")?;
        std::io::copy(&mut entry, &mut file)
            .map_err(|error| format!("解压 Codex 下载包失败：{error}"))?;
        wrote = true;
        break;
    }
    if !wrote {
        return Err("Codex 下载包为空".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
            .map_err(|_| "无法设置 Codex 可执行权限")?;
    }
    Ok(target)
}

async fn verify_cli(program: &Path, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    platform::hide_console_tokio(&mut command);
    let output = tokio::time::timeout(Duration::from_secs(45), command.output())
        .await
        .map_err(|_| "验证引擎版本超时".to_string())?
        .map_err(|_| "无法运行已安装的引擎".to_string())?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("引擎无法启动：{}", clip(detail.trim(), 300)));
    }
    let out = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if out.is_empty() {
        return Err("引擎未返回版本信息".into());
    }
    Ok(out)
}

fn path_env(extra: &[&Path]) -> Option<std::ffi::OsString> {
    let mut dirs = Vec::new();
    for path in extra {
        dirs.push(path.to_path_buf());
    }
    dirs.extend(search_dirs());
    std::env::join_paths(dirs).ok()
}

async fn install_codex(
    app: &App,
    staging: &Path,
    progress: &impl Fn(&str, &str, u64, u64),
) -> Result<Value, String> {
    progress("resolving", "正在获取 Codex 最新版本…", 0, 0);
    let response = get_following(
        app,
        CODEX_RELEASE,
        &["api.github.com"],
        Duration::from_secs(30),
    )
    .await
    .map_err(|e| format!("获取 Codex 版本失败：{e}"))?;
    let bytes = limited(response, 2 * 1024 * 1024).await?;
    let release: Value = serde_json::from_slice(&bytes).map_err(|_| "Codex 版本信息格式异常")?;
    let tag = text(&release, "tag_name");
    let version = tag.strip_prefix("rust-v").unwrap_or(tag).to_owned();
    if version.is_empty() {
        return Err("Codex 版本信息缺少版本号".into());
    }
    let asset_name = codex_asset_name().ok_or("当前系统架构暂不支持自动安装 Codex")?;
    let asset = array(&release["assets"])
        .iter()
        .find(|asset| text(asset, "name") == asset_name)
        .ok_or("未找到当前平台对应的 Codex 安装包")?;
    let url = text(asset, "browser_download_url");
    let digest = text(asset, "digest");
    let Some(expected_sha) = digest.strip_prefix("sha256:") else {
        return Err("Codex 安装包缺少校验摘要，已停止安装".into());
    };
    let expected_size = asset["size"].as_u64();
    let archive = staging.join("codex.tar.gz");
    progress(
        "downloading",
        &format!("正在下载 Codex {version}…"),
        0,
        expected_size.unwrap_or(0),
    );
    download_file(
        app,
        url,
        &[
            "github.com",
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
            "github-releases.githubusercontent.com",
        ],
        &archive,
        expected_size,
        Some(&expected_sha.to_ascii_lowercase()),
        &format!("Codex {version}"),
        progress,
    )
    .await?;
    progress("extracting", "正在解压 Codex…", 0, 0);
    let target = extract_codex_archive(&archive, staging)?;
    let _ = fs::remove_file(&archive);
    progress("verifying", "正在验证 Codex 可执行文件…", 0, 0);
    let version_output = verify_cli(&target, &["--version".as_ref()]).await?;
    if !version_output.to_ascii_lowercase().contains("codex") {
        return Err("已安装的 Codex 未返回预期版本信息".into());
    }
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Codex 可执行文件名无效")?
        .to_owned();
    write_manifest(
        staging,
        &json!({
            "engine": "codex",
            "version": version,
            "file": file_name,
            "archive": asset_name,
            "installedAt": chrono::Utc::now().timestamp(),
        }),
    )?;
    Ok(json!({"version":version,"versionOutput":version_output,"path":target.to_string_lossy()}))
}

async fn install_dsh(
    app: &App,
    staging: &Path,
    progress: &impl Fn(&str, &str, u64, u64),
) -> Result<Value, String> {
    let archive_name = node_archive_name().ok_or("当前系统架构暂不支持自动安装 DSH")?;
    let base = format!("https://nodejs.org/dist/v{NODE_VERSION}/");
    progress("resolving", "正在读取 Node.js 校验信息…", 0, 0);
    let sums = fetch_text(
        app,
        &format!("{base}SHASUMS256.txt"),
        &["nodejs.org"],
        128 * 1024,
    )
    .await?;
    let node_sha = shasum_for(&sums, &archive_name).ok_or("Node.js 校验信息不完整，已停止安装")?;
    let archive = staging.join(&archive_name);
    progress(
        "downloading",
        &format!("正在下载 Node.js {NODE_VERSION}…"),
        0,
        0,
    );
    download_file(
        app,
        &format!("{base}{archive_name}"),
        &["nodejs.org"],
        &archive,
        None,
        Some(&node_sha),
        &format!("Node.js {NODE_VERSION}"),
        progress,
    )
    .await?;
    progress("extracting", "正在解压 Node.js…", 0, 0);
    let node_root = staging.join("node");
    extract_archive(&archive, &node_root)?;
    let _ = fs::remove_file(&archive);
    let node = find_named_file(&node_root, &["node", "node.exe"], 0)
        .ok_or("Node.js 解压后缺少 node 可执行文件")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755))
            .map_err(|_| "无法设置 Node.js 可执行权限")?;
    }
    let npm_cli =
        find_named_file(&node_root, &["npm-cli.js"], 0).ok_or("Node.js 解压后缺少 npm 安装工具")?;
    let app_dir = staging.join("app");
    fs::create_dir_all(&app_dir).map_err(|_| "无法创建 DSH 安装目录")?;
    progress(
        "installing",
        &format!("正在安装 DSH {DSH_PACKAGE_VERSION}…"),
        0,
        0,
    );
    let mut npm = Command::new(&node);
    npm.arg(&npm_cli)
        .arg("install")
        .arg("--prefix")
        .arg(&app_dir)
        .arg("--cache")
        .arg(staging.join("npm-cache"))
        .arg("--no-audit")
        .arg("--no-fund")
        .arg("--no-progress")
        .arg("--loglevel=error")
        .arg(format!("@deepseek-ai/dsh@{DSH_PACKAGE_VERSION}"))
        .current_dir(staging)
        .env("NO_COLOR", "1")
        .env("npm_config_update_notifier", "false")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(path) = path_env(&[
        node.parent().unwrap_or(&node_root),
        &npm_cli.parent().unwrap_or(&node_root),
    ]) {
        npm.env("PATH", path);
    }
    platform::hide_console_tokio(&mut npm);
    let output = tokio::time::timeout(Duration::from_secs(1200), npm.output())
        .await
        .map_err(|_| "安装 DSH 超时，请重试".to_string())?
        .map_err(|_| "无法启动 npm 安装 DSH".to_string())?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = detail.trim();
        return Err(format!(
            "安装 DSH 失败：{}",
            clip(
                if detail.is_empty() {
                    "npm 安装失败"
                } else {
                    detail
                },
                400
            )
        ));
    }
    // The npm cache is only needed for this one install. Keep it out of the
    // final engines/dsh directory (it can be several hundred MB).
    let _ = fs::remove_dir_all(staging.join("npm-cache"));
    let dsh_root = app_dir.join("node_modules/@deepseek-ai/dsh");
    let package_text =
        fs::read_to_string(dsh_root.join("package.json")).map_err(|_| "DSH 包安装不完整")?;
    let package: Value = serde_json::from_str(&package_text).map_err(|_| "DSH 包信息异常")?;
    let version = {
        let value = text(&package, "version");
        if value.is_empty() {
            DSH_PACKAGE_VERSION.to_owned()
        } else {
            value.to_owned()
        }
    };
    let bin = dsh_root.join("lib/bin.js");
    if !bin.is_file() {
        return Err("DSH 包缺少启动脚本".into());
    }
    progress("verifying", "正在验证 DSH 可执行文件…", 0, 0);
    let version_output = verify_cli(&node, &[bin.as_os_str(), "--version".as_ref()]).await?;
    let node_rel = node
        .strip_prefix(staging)
        .map_err(|_| "Node.js 安装路径异常")?;
    let bin_rel = bin.strip_prefix(staging).map_err(|_| "DSH 安装路径异常")?;
    write_manifest(
        staging,
        &json!({
            "engine": "dsh",
            "version": version,
            "node": node_rel.to_string_lossy(),
            "bin": bin_rel.to_string_lossy(),
            "nodeVersion": NODE_VERSION,
            "installedAt": chrono::Utc::now().timestamp(),
        }),
    )?;
    Ok(json!({"version":version,"versionOutput":version_output,"path":bin.to_string_lossy()}))
}

fn publish_install(app: &App, engine: &str, staging: &Path, info: Value) -> Result<Value, String> {
    let root = managed_root(app);
    let final_dir = root.join(engine);
    if final_dir.exists() {
        fs::remove_dir_all(&final_dir).map_err(|_| "无法替换旧引擎安装")?;
    }
    fs::rename(staging, &final_dir).map_err(|_| "无法保存引擎安装")?;
    app.db.set("research_engine", engine)?;
    let status = match engine {
        "dsh" => dsh::status(app),
        "codex" => codex::status(app),
        _ => json!({}),
    };
    Ok(json!({
        "engine": engine,
        "version": text(&info, "version"),
        "path": final_dir.to_string_lossy(),
        "researchEngine": engine,
        "status": status,
    }))
}

#[tauri::command]
pub async fn engine_install(
    app: State<'_, App>,
    window: tauri::WebviewWindow,
    engine: String,
    job: u64,
) -> Result<Value, String> {
    if !matches!(engine.as_str(), "dsh" | "codex") {
        return Err("不支持的引擎".into());
    }
    let task = app.jobs.start(jobs::Kind::Engine, job)?;
    let root = managed_root(&app);
    fs::create_dir_all(&root).map_err(|_| "无法创建引擎安装目录")?;
    let staging = root.join(format!(".{engine}-{job}.staging"));
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging).map_err(|_| "无法创建引擎安装目录")?;
    let progress = |phase: &str, message: &str, received: u64, total: u64| {
        let _ = window.emit(
            "engine-progress",
            json!({
                "job": job,
                "engine": engine,
                "phase": phase,
                "message": message,
                "received": received,
                "total": total
            }),
        );
    };
    let work = async {
        if engine == "codex" {
            install_codex(&app, &staging, &progress).await
        } else {
            install_dsh(&app, &staging, &progress).await
        }
    };
    let result = task.run(work).await.map_err(|error| {
        if error == "任务已取消" {
            "安装已取消".to_owned()
        } else {
            error
        }
    });
    let outcome = result.and_then(|info| {
        let result = publish_install(&app, &engine, &staging, info);
        if result.is_ok() {
            progress("done", "安装完成", 0, 0);
        }
        result
    });
    if outcome.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    outcome
}

#[tauri::command]
pub fn engine_install_cancel(app: State<'_, App>, job: u64) -> bool {
    app.jobs.cancel(jobs::Kind::Engine, job)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_asset_names_match_every_supported_platform() {
        assert_eq!(
            codex_asset_name_for("macos", "aarch64").as_deref(),
            Some("codex-aarch64-apple-darwin.tar.gz")
        );
        assert_eq!(
            codex_asset_name_for("windows", "x86_64").as_deref(),
            Some("codex-x86_64-pc-windows-msvc.exe.tar.gz")
        );
        assert_eq!(
            codex_asset_name_for("linux", "x86_64").as_deref(),
            Some("codex-x86_64-unknown-linux-musl.tar.gz")
        );
        assert!(!codex_asset_name_for("windows", "ppc64").is_some());
    }

    #[test]
    fn shasum_lines_are_read_by_exact_asset_name() {
        let sums =
            "a".repeat(64) + "  node-v26.15.1-win-x64.zip\n" + &"b".repeat(64) + "  other.zip\n";
        assert_eq!(
            shasum_for(&sums, "node-v26.15.1-win-x64.zip"),
            Some("a".repeat(64))
        );
        assert_eq!(shasum_for(&sums, "other.zip"), Some("b".repeat(64)));
        assert_eq!(shasum_for(&sums, "missing.zip"), None);
    }

    fn fake_asar(path: &Path, entries: &[&[&str]]) {
        fn insert(node: &mut Value, parts: &[&str]) {
            if parts.is_empty() {
                return;
            }
            if node.get("files").is_none() {
                node["files"] = json!({});
            }
            if parts.len() == 1 {
                node["files"][parts[0]] = json!({"size": 1, "offset": "0"});
                return;
            }
            if node["files"][parts[0]].is_null() {
                node["files"][parts[0]] = json!({"files": {}});
            }
            insert(&mut node["files"][parts[0]], &parts[1..]);
        }
        let mut root = json!({"files": {}});
        for parts in entries {
            insert(&mut root, parts);
        }
        let header = serde_json::to_vec(&root).unwrap();
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&4u32.to_le_bytes());
        bytes.extend_from_slice(&((header.len() + 8) as u32).to_le_bytes());
        bytes.extend_from_slice(&((header.len() + 4) as u32).to_le_bytes());
        bytes.extend_from_slice(&(header.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&header);
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn dsh_desktop_layouts_are_detected_from_the_asar_header() {
        let dir = tempfile::tempdir().unwrap();
        let next = dir.path().join("next.asar");
        let next_parts = ["node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"];
        fake_asar(&next, &[&next_parts[..]]);
        let prefix = desktop_dsh_prefix(&next).unwrap();
        assert_eq!(prefix.len(), 1);
        assert_eq!(
            PathBuf::from(prefix[0].clone()),
            path_parts(&next, &next_parts)
        );

        let official = dir.path().join("official.asar");
        let official_parts = [
            "dsh",
            "node_modules",
            "@deepseek-ai",
            "dsh-desktop-host",
            "lib",
            "cli.js",
        ];
        fake_asar(&official, &[&official_parts[..]]);
        let prefix = desktop_dsh_prefix(&official).unwrap();
        assert_eq!(prefix.len(), 2);
        assert_eq!(prefix[0], "--expose-internals");
        assert_eq!(
            PathBuf::from(prefix[1].clone()),
            path_parts(&official, &official_parts)
        );

        let unrelated = dir.path().join("unrelated.asar");
        fake_asar(&unrelated, &[&["resources", "other.js"][..]]);
        assert!(desktop_dsh_prefix(&unrelated).is_none());
        assert!(desktop_dsh_prefix(&dir.path().join("missing.asar")).is_none());
    }

    #[test]
    fn dsh_desktop_priority_prefers_dsh_next_over_other_names() {
        assert!(
            desktop_dsh_priority("dsh next.app") < desktop_dsh_priority("deepseek harness.app")
        );
        assert!(
            desktop_dsh_priority("deepseek harness.app")
                < desktop_dsh_priority("dsh computer use.app")
        );
    }

    #[test]
    fn managed_paths_are_confined_to_the_engine_directory() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let codex = managed_root(&app).join("codex");
        fs::create_dir_all(&codex).unwrap();
        fs::write(codex.join("codex"), b"fake").unwrap();
        write_manifest(
            &codex,
            &json!({"engine":"codex","version":"1.2.3","file":"codex"}),
        )
        .unwrap();
        assert_eq!(managed_codex(&app), Some(codex.join("codex")));
        assert_eq!(managed_version(&app, "codex").as_deref(), Some("1.2.3"));
        write_manifest(&codex, &json!({"engine":"codex","file":"../../outside"})).unwrap();
        assert_eq!(managed_codex(&app), None);
    }

    #[test]
    fn codex_tarball_is_extracted_as_a_single_executable() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("codex.tar.gz");
        let file = File::create(&archive).unwrap();
        let mut builder = tar::Builder::new(GzEncoder::new(file, Compression::fast()));
        let mut header = tar::Header::new_gnu();
        header.set_size(8);
        header.set_mode(0o755);
        header.set_cksum();
        builder
            .append_data(
                &mut header,
                "codex-x86_64-apple-darwin",
                &b"#!/bin/true"[..8],
            )
            .unwrap();
        builder.finish().unwrap();
        builder.into_inner().unwrap().finish().unwrap();
        let out = dir.path().join("out");
        let target = extract_codex_archive(&archive, &out).unwrap();
        let expected = if cfg!(target_os = "windows") {
            "codex.exe"
        } else {
            "codex"
        };
        assert_eq!(target, out.join(expected));
        assert_eq!(fs::read(&target).unwrap(), b"#!/bin/t");
    }
    #[test]
    fn zip_archive_extracts_node_layout_and_finds_tools() {
        use std::io::Write as _;
        use zip::write::SimpleFileOptions;
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("node.zip");
        let file = File::create(&archive).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("node-v26.15.1-win-x64/node.exe", options)
            .unwrap();
        zip.write_all(b"fake node").unwrap();
        zip.start_file(
            "node-v26.15.1-win-x64/node_modules/npm/bin/npm-cli.js",
            options,
        )
        .unwrap();
        zip.write_all(b"// npm").unwrap();
        zip.finish().unwrap();
        let out = dir.path().join("out");
        extract_zip(&archive, &out).unwrap();
        assert_eq!(
            fs::read(out.join("node-v26.15.1-win-x64/node.exe")).unwrap(),
            b"fake node"
        );
        assert_eq!(
            find_named_file(&out, &["npm-cli.js"], 0).unwrap(),
            out.join("node-v26.15.1-win-x64/node_modules/npm/bin/npm-cli.js")
        );
    }

    #[cfg(unix)]
    #[test]
    fn tar_archive_preserves_executable_permissions_for_node() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("node.tar.gz");
        let file = File::create(&archive).unwrap();
        let mut builder = tar::Builder::new(GzEncoder::new(file, Compression::fast()));
        let mut header = tar::Header::new_gnu();
        header.set_size(4);
        header.set_mode(0o755);
        header.set_cksum();
        builder
            .append_data(
                &mut header,
                "node-v26.15.1-darwin-arm64/bin/node",
                &b"node"[..],
            )
            .unwrap();
        builder.finish().unwrap();
        builder.into_inner().unwrap().finish().unwrap();
        let out = dir.path().join("out");
        extract_tar_gz(&archive, &out).unwrap();
        let node = out.join("node-v26.15.1-darwin-arm64/bin/node");
        assert_eq!(fs::read(&node).unwrap(), b"node");
        assert_eq!(
            fs::metadata(&node).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[tokio::test]
    #[ignore = "live network: downloads Codex; run manually"]
    async fn live_codex_install_publishes_and_detects() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let staging = managed_root(&app).join("staging-codex");
        fs::create_dir_all(&staging).unwrap();
        let info = install_codex(&app, &staging, &|phase, message, _, _| {
            eprintln!("codex {phase}: {message}");
        })
        .await
        .unwrap();
        assert!(!text(&info, "version").is_empty());
        publish_install(&app, "codex", &staging, info).unwrap();
        assert!(managed_codex(&app).is_some());
        let status = codex::status(&app);
        assert_eq!(status["available"], true);
        assert_eq!(status["managed"], true);
        assert_eq!(status["label"], "RepoSwell 已安装的 Codex");
    }

    #[tokio::test]
    #[ignore = "live network: downloads Node.js and npm packages; run manually"]
    async fn live_dsh_install_publishes_and_detects() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let staging = managed_root(&app).join("staging-dsh");
        fs::create_dir_all(&staging).unwrap();
        let info = install_dsh(&app, &staging, &|phase, message, _, _| {
            eprintln!("dsh {phase}: {message}");
        })
        .await
        .unwrap();
        assert!(!text(&info, "version").is_empty());
        assert!(!staging.join("npm-cache").exists());
        publish_install(&app, "dsh", &staging, info).unwrap();
        assert!(managed_dsh(&app).is_some());
        let status = dsh::status(&app);
        assert_eq!(status["available"], true);
        assert_eq!(status["managed"], true);
    }
}
