//! In-app update checks and verified update-package downloads.
//! Only the public GitHub Releases of this repository are consulted; no
//! credentials are needed, and no downloaded file is opened before its SHA-256
//! has been checked against the release's published manifest.
use super::*;
use reqwest::Url;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const REPO: &str = "alanhaskey/reposwell";
const LATEST_API: &str = "https://api.github.com/repos/alanhaskey/reposwell/releases/latest";
const DOWNLOAD_PREFIX: &str = "https://github.com/alanhaskey/reposwell/releases/download/";
const MANIFEST: &str = "SHA256SUMS.txt";
const CACHE_KEY: &str = "app-update:latest";
const CACHE_TTL: i64 = 6 * 60 * 60;
const MAX_RELEASE_BYTES: usize = 5_000_000;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_UPDATE_BYTES: u64 = 400 * 1024 * 1024;
const MAX_NOTES_CHARS: usize = 30_000;
const RECORD_FILE: &str = "downloaded.json";

#[derive(Clone, Serialize, Deserialize)]
struct AssetInfo {
    name: String,
    size: u64,
    url: String,
    #[serde(default)]
    digest: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct ReleaseInfo {
    version: String,
    tag: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
    url: String,
    #[serde(default)]
    published_at: String,
    assets: Vec<AssetInfo>,
    #[serde(default)]
    checked_at: i64,
}

fn version_from_tag(raw: &str) -> Option<Version> {
    let tag = raw.trim();
    if tag.is_empty()
        || tag.len() > 64
        || !tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_' | 'v' | 'V'))
    {
        return None;
    }
    let value = tag
        .strip_prefix('v')
        .or_else(|| tag.strip_prefix('V'))
        .unwrap_or(tag);
    Version::parse(value).ok()
}

fn safe_asset_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 180
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
        && (name == MANIFEST || name.starts_with("RepoSwell-"))
}

fn official_asset_url(tag: &str, name: &str) -> String {
    format!("{DOWNLOAD_PREFIX}{tag}/{name}")
}

fn appimage_env() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some_and(|value| !value.is_empty())
}

fn api_url(app: &App) -> String {
    #[cfg(test)]
    if let Some(port) = app.fixture_port {
        return format!("http://127.0.0.1:{port}/releases/latest");
    }
    let _ = app;
    LATEST_API.to_string()
}

fn normalize_release(raw: &Value, checked_at: i64) -> Result<ReleaseInfo, String> {
    if raw["draft"] == true || raw["prerelease"] == true {
        return Err("最新发布不是正式版本".into());
    }
    let tag = text(raw, "tag_name").trim();
    let version = version_from_tag(tag).ok_or("GitHub 返回的最新版本号无效")?;
    let mut assets = Vec::new();
    for item in array(&raw["assets"]) {
        let name = text(item, "name");
        let url = text(item, "browser_download_url");
        if !safe_asset_name(name) || url != official_asset_url(tag, name) {
            continue;
        }
        if item["state"]
            .as_str()
            .is_some_and(|state| state != "uploaded")
        {
            continue;
        }
        let Some(size) = item["size"].as_u64() else {
            continue;
        };
        let digest = text(item, "digest").trim().to_ascii_lowercase();
        let digest = if digest.starts_with("sha256:")
            && digest.len() == 71
            && digest[7..].chars().all(|c| c.is_ascii_hexdigit())
        {
            digest
        } else {
            String::new()
        };
        assets.push(AssetInfo {
            name: name.to_owned(),
            size,
            url: url.to_owned(),
            digest,
        });
    }
    let title = text(raw, "name").trim();
    let title = if title.is_empty() {
        format!("RepoSwell {version}")
    } else {
        title.chars().take(300).collect()
    };
    let body = text(raw, "body")
        .trim()
        .chars()
        .take(MAX_NOTES_CHARS)
        .collect();
    Ok(ReleaseInfo {
        version: version.to_string(),
        tag: tag.to_owned(),
        title,
        body,
        url: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        published_at: text(raw, "published_at").to_owned(),
        assets,
        checked_at,
    })
}

fn select_asset<'a>(assets: &'a [AssetInfo], os: &str, appimage: bool) -> Option<&'a AssetInfo> {
    let suffix = match (os, appimage) {
        ("windows", _) => "windows-x64-setup.exe",
        ("linux", true) => "linux-x64.AppImage",
        ("linux", false) => "linux-x64.deb",
        ("macos", _) => "macOS-universal.dmg",
        _ => return None,
    };
    assets
        .iter()
        .find(|asset| asset.name.starts_with("RepoSwell-") && asset.name.ends_with(suffix))
}

fn public_asset(asset: &AssetInfo) -> Value {
    json!({"name": asset.name, "size": asset.size})
}

fn public_record(record: &Value) -> Value {
    json!({
        "version": text(record, "version"),
        "asset": text(record, "asset"),
        "file": text(record, "file"),
        "size": record["size"].as_u64().unwrap_or(0),
        "sha256": text(record, "sha256"),
    })
}

/// Parse the release's SHA256SUMS.txt and return the digest for exactly this
/// platform asset. A missing, malformed or conflicting line fails closed.
fn manifest_digest(text: &str, asset_name: &str) -> Result<String, String> {
    let mut found: Option<String> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let hash = parts.next().ok_or("校验清单格式异常")?;
        let file = parts
            .next()
            .ok_or("校验清单格式异常")?
            .trim_start_matches('*');
        if parts.next().is_some() {
            return Err("校验清单格式异常".into());
        }
        if file != asset_name {
            continue;
        }
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("更新包校验值格式异常".into());
        }
        let hash = hash.to_ascii_lowercase();
        if found.as_ref().is_some_and(|previous| previous != &hash) {
            return Err("校验清单中的更新包校验值冲突".into());
        }
        found = Some(hash);
    }
    found.ok_or_else(|| "校验清单中没有当前平台的更新包".into())
}

async fn send_latest(
    app: &App,
    url: &str,
    token: Option<&str>,
) -> Result<reqwest::Response, String> {
    let mut request = app
        .http
        .get(url)
        .timeout(Duration::from_secs(18))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    request
        .send()
        .await
        .map_err(|_| "连接 GitHub 检查更新失败，请检查网络后重试".to_string())
}

async fn latest_json(app: &App) -> Result<Value, String> {
    let url = api_url(app);
    let mut response = send_latest(app, &url, None).await?;
    let mut status = response.status().as_u16();
    let mut used_token = false;
    if matches!(status, 403 | 429) {
        // Anonymous API access is rate-limited per shared IP. If the user has
        // already saved a GitHub token, retry only after the anonymous limit
        // was hit; update checks otherwise never read the credential store.
        if let Ok(cfg) = app.db.config(false) {
            if !cfg.token.is_empty() {
                used_token = true;
                response = send_latest(app, &url, Some(&cfg.token)).await?;
                status = response.status().as_u16();
            }
        }
    }
    match status {
        200 => {}
        404 => return Err("还没有可用的正式版本".into()),
        403 | 429 if used_token => {
            return Err("GitHub 暂时限制了更新检查，请稍后重试".into());
        }
        403 | 429 => {
            return Err("GitHub 暂时限制了更新检查，请稍后重试或在设置中配置 GitHub Token".into());
        }
        401 => return Err("GitHub 更新接口认证失败，请检查已保存的 Token".into()),
        n => return Err(format!("GitHub 更新服务暂不可用（{n}）")),
    }
    let bytes = limited(response, MAX_RELEASE_BYTES)
        .await
        .map_err(|_| "GitHub 返回的版本信息过大".to_string())?;
    serde_json::from_slice(&bytes).map_err(|_| "GitHub 返回的版本信息格式异常".into())
}

async fn fetch_latest(app: &App) -> Result<ReleaseInfo, String> {
    let raw = latest_json(app).await?;
    normalize_release(&raw, chrono::Utc::now().timestamp())
}

fn updates_dir(app: &App) -> PathBuf {
    let db = app.db.database_path();
    if db == Path::new(":memory:") {
        std::env::temp_dir().join(format!("reposwell-updates-{}", std::process::id()))
    } else {
        db.parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .join("updates")
    }
}

fn record_path(app: &App) -> PathBuf {
    updates_dir(app).join(RECORD_FILE)
}

fn read_record(app: &App) -> Option<Value> {
    let raw = fs::read_to_string(record_path(app)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_record(app: &App, record: &Value) -> Result<(), String> {
    let dir = updates_dir(app);
    fs::create_dir_all(&dir).map_err(|_| "无法写入更新目录，请检查应用数据目录权限")?;
    let tmp = tempfile::Builder::new()
        .prefix(".update-record-")
        .suffix(".json")
        .tempfile_in(&dir)
        .map_err(|_| "无法写入更新目录，请检查应用数据目录权限")?;
    serde_json::to_writer(tmp.as_file(), record).map_err(|_| "无法保存更新记录")?;
    tmp.as_file().sync_all().map_err(|_| "无法保存更新记录")?;
    tmp.persist(record_path(app))
        .map_err(|_| "无法保存更新记录")?;
    Ok(())
}

fn remove_record(app: &App) {
    let _ = fs::remove_file(record_path(app));
}

fn downloaded_for(app: &App, release: &ReleaseInfo, asset: &AssetInfo) -> Option<Value> {
    let record = read_record(app)?;
    if text(&record, "version") != release.version || text(&record, "asset") != asset.name {
        return None;
    }
    let file = text(&record, "file");
    if file != asset.name || !safe_asset_name(file) {
        return None;
    }
    let sha = text(&record, "sha256");
    if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    if record["size"].as_u64() != Some(asset.size) {
        return None;
    }
    let path = updates_dir(app).join(&release.version).join(file);
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() != asset.size {
        return None;
    }
    Some(public_record(&record))
}

fn cleanup_old_updates(base: &Path, keep: &str) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name != keep && kind.is_dir() && Version::parse(&name).is_ok() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "无法读取更新包")?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| "无法读取更新包")?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

async fn check_with(
    app: &App,
    force: bool,
    current: &str,
    os: &str,
    appimage: bool,
) -> Result<Value, String> {
    let current = Version::parse(current).map_err(|_| "当前版本号无效")?;
    let mut cached = false;
    let mut release = if force {
        None
    } else {
        app.db
            .cache(CACHE_KEY, CACHE_TTL)
            .and_then(|value| serde_json::from_value::<ReleaseInfo>(value).ok())
    };
    if release.is_none() {
        let fresh = fetch_latest(app).await?;
        if let Ok(value) = serde_json::to_value(&fresh) {
            let _ = app.db.put(CACHE_KEY, &value);
        }
        release = Some(fresh);
    } else {
        cached = true;
    }
    let release = release.expect("release is present");
    let latest = Version::parse(&release.version).map_err(|_| "最新版本号无效")?;
    let available = latest > current;
    let asset = select_asset(&release.assets, os, appimage);
    let downloaded = if available {
        asset.and_then(|asset| downloaded_for(app, &release, asset))
    } else {
        None
    };
    let release_public = json!({
        "version": release.version,
        "tag": release.tag,
        "title": release.title,
        "body": release.body,
        "url": release.url,
        "publishedAt": release.published_at,
        "asset": asset.map(public_asset),
    });
    Ok(json!({
        "current": current.to_string(),
        "latest": release.version,
        "available": available,
        "checkedAt": release.checked_at,
        "cached": cached,
        "release": release_public,
        "downloaded": downloaded,
    }))
}

async fn download_release(
    app: &App,
    release: &ReleaseInfo,
    current: &str,
    os: &str,
    appimage: bool,
    task: &jobs::Job<'_>,
    notify: impl Fn(u64, Option<u64>, &str),
) -> Result<Value, String> {
    let current = Version::parse(current).map_err(|_| "当前版本号无效")?;
    let latest = Version::parse(&release.version).map_err(|_| "最新版本号无效")?;
    if latest <= current {
        return Err("当前已是最新版本".into());
    }
    let asset = select_asset(&release.assets, os, appimage)
        .ok_or("当前平台没有匹配的更新包，请前往 Release 页面下载")?;
    if asset.size == 0 || asset.size > MAX_UPDATE_BYTES {
        return Err("更新包大小异常，已取消下载".into());
    }
    let base = updates_dir(app);
    let dir = base.join(&release.version);
    // A previous successful download is reusable without another network round
    // trip. Its record was written only after the same manifest check, and the
    // file is re-hashed again before it can be opened.
    if let Some(existing) = read_record(app) {
        let recorded_digest = text(&existing, "sha256").to_ascii_lowercase();
        let digest_matches = match asset.digest.strip_prefix("sha256:") {
            Some(expected) => expected.eq_ignore_ascii_case(&recorded_digest),
            None => true,
        };
        if text(&existing, "version") == release.version
            && text(&existing, "asset") == asset.name
            && text(&existing, "file") == asset.name
            && existing["size"].as_u64() == Some(asset.size)
            && recorded_digest.len() == 64
            && recorded_digest.chars().all(|c| c.is_ascii_hexdigit())
            && digest_matches
        {
            let path = dir.join(&asset.name);
            if fs::metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() == asset.size) {
                return Ok(public_record(&existing));
            }
        }
    }
    let manifest = release
        .assets
        .iter()
        .find(|item| item.name == MANIFEST)
        .ok_or("本次发布缺少 SHA-256 校验清单，已取消下载")?;
    let manifest_url = Url::parse(&manifest.url).map_err(|_| "校验清单地址无效")?;
    let manifest_response =
        download::public_get(app, manifest_url, Duration::from_secs(30)).await?;
    let manifest_bytes = limited(manifest_response, MAX_MANIFEST_BYTES)
        .await
        .map_err(|_| "校验清单过大")?;
    let manifest_text =
        String::from_utf8(manifest_bytes).map_err(|_| "校验清单不是文本".to_string())?;
    let sha256 = manifest_digest(&manifest_text, &asset.name)?;
    if let Some(expected) = asset.digest.strip_prefix("sha256:") {
        if !expected.eq_ignore_ascii_case(&sha256) {
            return Err("更新包校验值与 Release 元数据不一致".into());
        }
    }

    fs::create_dir_all(&base).map_err(|_| "无法写入更新目录，请检查应用数据目录权限")?;
    fs::create_dir_all(&dir).map_err(|_| "无法写入更新目录，请检查应用数据目录权限")?;

    let target = dir.join(&asset.name);
    if let Ok(meta) = target.symlink_metadata() {
        if meta.is_file() || meta.file_type().is_symlink() {
            fs::remove_file(&target).map_err(|_| "无法替换已有更新包，请检查应用数据目录权限")?;
        } else {
            return Err("更新包路径异常，已取消下载".into());
        }
    }
    let asset_url = Url::parse(&asset.url).map_err(|_| "更新包地址无效")?;
    let response = download::public_get(app, asset_url, Duration::from_secs(3600)).await?;
    let filename = download::transfer(
        response,
        &dir,
        &asset.name,
        Some(asset.size),
        &format!("sha256:{sha256}"),
        task,
        notify,
    )
    .await?;
    if filename != asset.name {
        return Err("更新包保存名称异常，请重新下载".into());
    }
    let path = dir.join(&filename);
    let size = fs::metadata(&path)
        .map_err(|_| "无法读取已下载的更新包")?
        .len();
    let record = json!({
        "version": release.version,
        "asset": asset.name,
        "file": filename,
        "size": size,
        "sha256": sha256,
    });
    write_record(app, &record)?;
    cleanup_old_updates(&base, &release.version);
    Ok(public_record(&record))
}

async fn download_latest(
    app: &App,
    version: &str,
    task: &jobs::Job<'_>,
    notify: impl Fn(u64, Option<u64>, &str),
) -> Result<Value, String> {
    let current = env!("CARGO_PKG_VERSION");
    let current_version = Version::parse(current).map_err(|_| "当前版本号无效")?;
    let wanted = Version::parse(version.trim().trim_start_matches(['v', 'V']))
        .map_err(|_| "更新版本号无效")?;
    let release = fetch_latest(app).await?;
    let latest = Version::parse(&release.version).map_err(|_| "最新版本号无效")?;
    if latest <= current_version {
        return Err("当前已是最新版本".into());
    }
    if latest != wanted {
        return Err("版本信息已变化，请重新检查更新".into());
    }
    if let Ok(value) = serde_json::to_value(&release) {
        let _ = app.db.put(CACHE_KEY, &value);
    }
    download_release(
        app,
        &release,
        current,
        std::env::consts::OS,
        appimage_env(),
        task,
        notify,
    )
    .await
}

#[tauri::command]
pub async fn update_check(app: State<'_, App>, force: bool) -> Result<Value, String> {
    let started = Instant::now();
    let result = check_with(
        &app,
        force,
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        appimage_env(),
    )
    .await;
    app.db
        .stat("update_check", started.elapsed().as_millis() as u64);
    result
}

#[tauri::command]
pub async fn update_download(
    app: State<'_, App>,
    window: tauri::WebviewWindow,
    version: String,
    job: u64,
) -> Result<Value, String> {
    let task = app.jobs.start(jobs::Kind::Download, job)?;
    let started = Instant::now();
    let work = download_latest(&app, &version, &task, |received, total, phase| {
        let _ = window.emit(
            "update-progress",
            json!({"job":job,"received":received,"total":total.unwrap_or(0),"phase":phase}),
        );
    });
    let result = task.run(work).await;
    let result = task.finish(result);
    let event = match &result {
        Ok(_) => "update_download",
        Err(error) if error == download::CANCELLED => "update_download_cancel",
        Err(_) => "update_download_error",
    };
    app.db.stat(event, started.elapsed().as_millis() as u64);
    result
}

fn verified_downloaded_path(app: &App) -> Result<PathBuf, String> {
    let record = read_record(app).ok_or("还没有下载更新包")?;
    let current = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| "当前版本号无效")?;
    let version = Version::parse(text(&record, "version")).map_err(|_| "更新包记录无效")?;
    if version <= current {
        return Err("已下载的更新包不再比当前版本新，请重新检查更新".into());
    }
    let asset = text(&record, "asset");
    let file = text(&record, "file");
    if asset == MANIFEST || !safe_asset_name(asset) || file != asset {
        return Err("更新包记录无效，已取消打开".into());
    }
    let sha = text(&record, "sha256").to_ascii_lowercase();
    let size = record["size"].as_u64().ok_or("更新包记录无效")?;
    if size == 0
        || size > MAX_UPDATE_BYTES
        || sha.len() != 64
        || !sha.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err("更新包记录无效，已取消打开".into());
    }
    let base = updates_dir(app);
    let base_canonical = platform::canonicalize(&base).map_err(|_| "更新包不存在，请重新下载")?;
    let path = base.join(version.to_string()).join(file);
    let path_canonical = platform::canonicalize(&path).map_err(|_| {
        remove_record(app);
        "更新包不存在，请重新下载"
    })?;
    if !path_canonical.starts_with(&base_canonical) {
        return Err("更新包路径无效，已取消打开".into());
    }
    let meta = fs::metadata(&path_canonical).map_err(|_| "更新包不存在，请重新下载")?;
    if !meta.is_file() || meta.len() != size {
        let _ = fs::remove_file(&path_canonical);
        remove_record(app);
        return Err("更新包不完整，已移除，请重新下载".into());
    }
    let actual = sha256_file(&path_canonical).map_err(|_| "无法校验更新包，已取消打开")?;
    if actual != sha {
        let _ = fs::remove_file(&path_canonical);
        remove_record(app);
        return Err("更新包校验失败，已移除，请重新下载".into());
    }
    Ok(path_canonical)
}

#[tauri::command]
pub async fn update_open(app: State<'_, App>) -> Result<bool, String> {
    let path = verified_downloaded_path(&app)?;
    let _file = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    #[cfg(target_os = "linux")]
    if _file.ends_with(".AppImage") {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&path)
            .map_err(|_| "无法读取更新包")?
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).map_err(|_| "无法设置更新包执行权限")?;
        std::process::Command::new(&path)
            .spawn()
            .map_err(|_| "无法打开更新包".to_string())?;
        app.db.stat("update_open", 0);
        return Ok(true);
    }
    platform::open_path(&path)?;
    app.db.stat("update_open", 0);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener, thread};

    fn assets() -> Vec<AssetInfo> {
        vec![
            AssetInfo {
                name: "RepoSwell-9.9.9-windows-x64-setup.exe".into(),
                size: 10,
                url: official_asset_url("v9.9.9", "RepoSwell-9.9.9-windows-x64-setup.exe"),
                digest: String::new(),
            },
            AssetInfo {
                name: "RepoSwell-9.9.9-linux-x64.deb".into(),
                size: 11,
                url: official_asset_url("v9.9.9", "RepoSwell-9.9.9-linux-x64.deb"),
                digest: String::new(),
            },
            AssetInfo {
                name: "RepoSwell-9.9.9-linux-x64.AppImage".into(),
                size: 12,
                url: official_asset_url("v9.9.9", "RepoSwell-9.9.9-linux-x64.AppImage"),
                digest: String::new(),
            },
            AssetInfo {
                name: "RepoSwell-9.9.9-macOS-universal.dmg".into(),
                size: 13,
                url: official_asset_url("v9.9.9", "RepoSwell-9.9.9-macOS-universal.dmg"),
                digest: String::new(),
            },
        ]
    }

    fn release_with(assets: Vec<AssetInfo>) -> ReleaseInfo {
        ReleaseInfo {
            version: "9.9.9".into(),
            tag: "v9.9.9".into(),
            title: "RepoSwell 9.9.9".into(),
            body: "更新说明".into(),
            url: format!("https://github.com/{REPO}/releases/tag/v9.9.9"),
            published_at: "2026-12-25T00:00:00Z".into(),
            assets,
            checked_at: 1,
        }
    }

    fn raw_release() -> Value {
        json!({
            "tag_name": "v9.9.9",
            "name": "RepoSwell 9.9.9",
            "body": "更新说明",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-25T00:00:00Z",
            "assets": assets().iter().map(|a| json!({
                "name": a.name,
                "size": a.size,
                "state": "uploaded",
                "digest": a.digest,
                "browser_download_url": a.url,
            })).collect::<Vec<_>>(),
        })
    }

    #[test]
    fn versions_and_assets_are_selected_exactly() {
        assert_eq!(version_from_tag("v1.2.3").unwrap(), Version::new(1, 2, 3));
        assert_eq!(version_from_tag("1.2.3").unwrap(), Version::new(1, 2, 3));
        assert!(version_from_tag("v1.2").is_none());
        assert!(version_from_tag("v1.2.3/../bad").is_none());
        let release = release_with(assets());
        assert_eq!(
            select_asset(&release.assets, "windows", false)
                .unwrap()
                .name,
            "RepoSwell-9.9.9-windows-x64-setup.exe"
        );
        assert_eq!(
            select_asset(&release.assets, "linux", true).unwrap().name,
            "RepoSwell-9.9.9-linux-x64.AppImage"
        );
        assert_eq!(
            select_asset(&release.assets, "linux", false).unwrap().name,
            "RepoSwell-9.9.9-linux-x64.deb"
        );
        assert_eq!(
            select_asset(&release.assets, "macos", false).unwrap().name,
            "RepoSwell-9.9.9-macOS-universal.dmg"
        );
        assert!(select_asset(&release.assets, "plan9", false).is_none());
        assert!(select_asset(&[], "windows", false).is_none());
        assert!(Version::parse("9.9.9").unwrap() > Version::parse("1.1.0").unwrap());
    }

    #[test]
    fn release_metadata_drops_untrusted_asset_urls_and_names() {
        let mut raw = raw_release();
        raw["assets"][0]["browser_download_url"] =
            json!("https://evil.example/RepoSwell-9.9.9-windows-x64-setup.exe");
        raw["assets"][1]["name"] = json!("../RepoSwell-9.9.9-linux-x64.deb");
        raw["assets"][2]["state"] = json!("uploaded-but-not");
        let release = normalize_release(&raw, 42).unwrap();
        assert_eq!(release.checked_at, 42);
        assert_eq!(release.version, "9.9.9");
        assert_eq!(
            release
                .assets
                .iter()
                .map(|a| a.name.as_str())
                .collect::<Vec<_>>(),
            vec!["RepoSwell-9.9.9-macOS-universal.dmg"]
        );
        assert!(normalize_release(
            &json!({"tag_name":"v1.2.3","draft":false,"prerelease":true,"assets":[]}),
            1
        )
        .is_err());
    }

    #[test]
    fn manifest_requires_one_exact_sha256_and_fails_closed() {
        let name = "RepoSwell-9.9.9-windows-x64-setup.exe";
        let good = "a".repeat(64);
        let text = format!("{good}  {name}\n{}  other.zip\n", "b".repeat(64));
        assert_eq!(manifest_digest(&text, name).unwrap(), good);
        assert_eq!(
            manifest_digest(&format!("{}  *{}\n", good.to_uppercase(), name), name).unwrap(),
            good
        );
        assert!(manifest_digest(&text, "RepoSwell-other.exe").is_err());
        assert!(manifest_digest(&format!("abc  {name}\n"), name).is_err());
        assert!(manifest_digest(
            &format!("{good}  {name}\n{}  {name}\n", "c".repeat(64)),
            name
        )
        .is_err());
        assert!(manifest_digest(&format!("{good}  {name} extra\n"), name).is_err());
    }

    fn serve_one(fixture: Vec<u8>) -> (u16, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer);
            let _ = socket.write_all(&fixture);
            let _ = socket.flush();
        });
        (port, handle)
    }

    #[tokio::test]
    async fn check_selects_platform_asset_and_caches_result() {
        let mut raw = raw_release();
        raw["assets"][0]["size"] = json!(10);
        let (port, handle) = serve_one(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                raw.to_string().len(),
                raw
            )
            .into_bytes(),
        );
        let dir = tempfile::tempdir().unwrap();
        let mut app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        app.fixture_port = Some(port);
        let info = check_with(&app, false, "1.1.0", "windows", false)
            .await
            .unwrap();
        handle.join().unwrap();
        assert_eq!(info["available"], true);
        assert_eq!(info["latest"], "9.9.9");
        assert_eq!(info["cached"], false);
        assert_eq!(
            info["release"]["asset"]["name"],
            "RepoSwell-9.9.9-windows-x64-setup.exe"
        );
        let again = check_with(&app, false, "1.1.0", "windows", false)
            .await
            .unwrap();
        assert_eq!(again["cached"], true);
        assert_eq!(again["available"], true);
        assert_eq!(again["latest"], "9.9.9");
        let same = check_with(&app, false, "9.9.9", "windows", false)
            .await
            .unwrap();
        assert_eq!(same["available"], false);
    }

    #[tokio::test]
    async fn download_verifies_asset_and_manifest_and_reuses_verified_file() {
        let payload = b"reposwell update payload";
        let sha = format!("{:x}", Sha256::digest(payload));
        let name = "RepoSwell-9.9.9-windows-x64-setup.exe";
        let manifest = format!("{sha}  {name}\n");
        let manifest_size = manifest.len() as u64;
        let manifest_for_server = manifest.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().unwrap();
                let mut line = [0u8; 2048];
                let count = std::io::Read::read(&mut socket, &mut line).unwrap_or(0);
                let request = String::from_utf8_lossy(&line[..count]);
                let body = if request.starts_with("GET /manifest") {
                    manifest_for_server.as_bytes().to_vec()
                } else if request.starts_with("GET /asset") {
                    payload.to_vec()
                } else {
                    panic!("unexpected request: {request}");
                };
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                std::io::Write::write_all(&mut socket, header.as_bytes()).unwrap();
                std::io::Write::write_all(&mut socket, &body).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let mut release = release_with(vec![
            AssetInfo {
                name: MANIFEST.into(),
                size: manifest_size,
                url: format!("http://127.0.0.1:{port}/manifest"),
                digest: String::new(),
            },
            AssetInfo {
                name: name.into(),
                size: payload.len() as u64,
                url: format!("http://127.0.0.1:{port}/asset"),
                digest: format!("sha256:{sha}"),
            },
        ]);
        release.version = "9.9.9".into();
        let jobs = jobs::Jobs::default();
        let job = jobs.start(jobs::Kind::Download, 1).unwrap();
        let result = download_release(
            &app,
            &release,
            "1.1.0",
            "windows",
            false,
            &job,
            |_, _, _| {},
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(result["sha256"], sha);
        let path = updates_dir(&app).join("9.9.9").join(name);
        assert_eq!(std::fs::read(&path).unwrap(), payload);
        assert!(read_record(&app).is_some());
        let again = download_release(
            &app,
            &release,
            "1.1.0",
            "windows",
            false,
            &job,
            |_, _, _| {},
        )
        .await
        .unwrap();
        assert_eq!(again, result);
        assert_eq!(
            downloaded_for(&app, &release, &release.assets[1]).unwrap(),
            result
        );
        assert!(download_release(
            &app,
            &release,
            "9.9.9",
            "windows",
            false,
            &job,
            |_, _, _| {},
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn corrupted_asset_is_rejected_and_no_file_is_published() {
        let payload = b"corrupted";
        let name = "RepoSwell-9.9.9-windows-x64-setup.exe";
        let manifest = format!("{}  {name}\n", "0".repeat(64));
        let manifest_size = manifest.len() as u64;
        let manifest_for_server = manifest.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().unwrap();
                let mut line = [0u8; 2048];
                let count = std::io::Read::read(&mut socket, &mut line).unwrap_or(0);
                let request = String::from_utf8_lossy(&line[..count]);
                let body = if request.starts_with("GET /manifest") {
                    manifest_for_server.as_bytes().to_vec()
                } else {
                    payload.to_vec()
                };
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                std::io::Write::write_all(&mut socket, header.as_bytes()).unwrap();
                std::io::Write::write_all(&mut socket, &body).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let release = release_with(vec![
            AssetInfo {
                name: MANIFEST.into(),
                size: manifest_size,
                url: format!("http://127.0.0.1:{port}/manifest"),
                digest: String::new(),
            },
            AssetInfo {
                name: name.into(),
                size: payload.len() as u64,
                url: format!("http://127.0.0.1:{port}/asset"),
                digest: String::new(),
            },
        ]);
        let jobs = jobs::Jobs::default();
        let job = jobs.start(jobs::Kind::Download, 2).unwrap();
        assert!(download_release(
            &app,
            &release,
            "1.1.0",
            "windows",
            false,
            &job,
            |_, _, _| {},
        )
        .await
        .is_err());
        server.join().unwrap();
        assert!(!updates_dir(&app).join("9.9.9").join(name).exists());
        assert!(read_record(&app).is_none());
    }

    #[test]
    fn downloaded_file_is_rehashed_and_tampering_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let name = "RepoSwell-9.9.9-windows-x64-setup.exe";
        let base = updates_dir(&app).join("9.9.9");
        fs::create_dir_all(&base).unwrap();
        let path = base.join(name);
        std::fs::write(&path, b"good").unwrap();
        let sha = format!("{:x}", Sha256::digest(b"good"));
        let record = json!({
            "version":"9.9.9", "asset":name, "file":name, "size":4, "sha256":sha
        });
        write_record(&app, &record).unwrap();
        assert_eq!(
            verified_downloaded_path(&app).unwrap(),
            platform::canonicalize(&path).unwrap()
        );
        std::fs::write(&path, b"evil").unwrap();
        let error = verified_downloaded_path(&app).unwrap_err();
        assert!(error.contains("校验失败"), "{error}");
        assert!(!path.exists());
        assert!(read_record(&app).is_none());

        let traversal = json!({
            "version":"9.9.9", "asset":"../desktop.sqlite3", "file":"../desktop.sqlite3",
            "size":4, "sha256":"0".repeat(64)
        });
        write_record(&app, &traversal).unwrap();
        assert!(verified_downloaded_path(&app).is_err());
    }

    #[tokio::test]
    #[ignore = "live public GitHub Releases feed; anonymous, no credentials"]
    async fn live_latest_release_is_parseable_for_windows() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let info = check_with(&app, true, "0.0.0", "windows", false)
            .await
            .unwrap();
        assert_eq!(info["available"], true);
        assert!(version_from_tag(info["release"]["tag"].as_str().unwrap()).is_some());
        assert!(info["release"]["asset"]["name"]
            .as_str()
            .unwrap()
            .ends_with("windows-x64-setup.exe"));
    }

    #[tokio::test]
    #[ignore = "live public GitHub update download; anonymous, downloads the Windows installer"]
    async fn live_update_download_matches_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap();
        let release = fetch_latest(&app).await.unwrap();
        if Version::parse(&release.version).unwrap() <= Version::parse("1.0.0").unwrap() {
            return;
        }
        let jobs = jobs::Jobs::default();
        let job = jobs.start(jobs::Kind::Download, 99).unwrap();
        let record = download_release(
            &app,
            &release,
            "1.0.0",
            "windows",
            false,
            &job,
            |_, _, _| {},
        )
        .await
        .unwrap();
        assert_eq!(text(&record, "version"), release.version);
        let path = updates_dir(&app)
            .join(&release.version)
            .join(text(&record, "file"));
        assert!(path.is_file());
        assert_eq!(sha256_file(&path).unwrap(), text(&record, "sha256"));
        let asset = release
            .assets
            .iter()
            .find(|asset| asset.name == text(&record, "asset"))
            .unwrap();
        assert!(downloaded_for(&app, &release, asset).is_some());
    }
}
