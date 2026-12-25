//! Public assets only. Never forward credentials to GitHub's object storage.
use crate::{
    array, github,
    jobs::{Job, Kind},
    platform, text, App,
};
use reqwest::{Response, Url};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

pub async fn public_get(app: &App, mut url: Url, timeout: Duration) -> Result<Response, String> {
    for _ in 0..5 {
        let response = app
            .http
            .get(url.clone())
            .timeout(timeout)
            .send()
            .await
            .map_err(|_| "连接 GitHub 下载服务失败，请重试")?;
        if response.status().is_success() {
            return Ok(response);
        }
        if !response.status().is_redirection() {
            return Err(format!("GitHub 下载失败（{}）", response.status().as_u16()));
        }
        url = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| url.join(v).ok())
            .ok_or("下载地址无效")?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !matches!(
                url.host_str(),
                Some(
                    "github.com"
                        | "codeload.github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                        | "user-images.githubusercontent.com"
                        | "private-user-images.githubusercontent.com"
                        | "raw.githubusercontent.com"
                        | "media.githubusercontent.com"
                        | "github-releases.githubusercontent.com"
                )
            )
        {
            return Err("不支持此下载来源".into());
        }
    }
    Err("下载重定向过多".into())
}

pub fn release(r: &Value) -> Value {
    let files: Vec<_> = array(&r["assets"])
        .iter()
        .filter(|a| a["state"] == "uploaded" && a["id"].is_u64())
        .map(|a| {
            json!({
                "id":a["id"], "name":a["name"], "size":a["size"],
                "url":a["browser_download_url"], "digest":a["digest"]
            })
        })
        .collect();
    json!({"tag":r["tag_name"],"title":r["name"],"body":text(r,"body").trim(),"digest":crate::hash(text(r,"body").trim()),"date":r["published_at"],"url":r["html_url"],"preview":r["prerelease"],"assets":files})
}
fn asset(
    name: &str,
    releases: &[Value],
    tag: &str,
    id: u64,
) -> Result<(Url, String, Option<u64>, String), String> {
    let release = releases
        .iter()
        .find(|v| v["tag"] == tag)
        .ok_or("版本已变更，请刷新发布列表")?;
    if !github::valid(name) || tag.is_empty() {
        return Err("项目或版本无效".into());
    }
    if id == 0 {
        let mut url = Url::parse(&format!("https://github.com/{name}/archive/refs/tags/")).unwrap();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .push(&format!("{tag}.zip"));
        let file = format!(
            "{}-{}.zip",
            name.split('/').next_back().unwrap(),
            tag.replace(['/', ':', '\\'], "-")
        );
        return Ok((url, file, None, String::new()));
    }
    let a = array(&release["assets"])
        .iter()
        .find(|v| v["id"] == id)
        .ok_or("没有找到该附件")?;
    let url = Url::parse(text(a, "url")).map_err(|_| "附件地址无效")?;
    if !url.as_str().to_ascii_lowercase().starts_with(&format!(
        "https://github.com/{}/releases/download/",
        name.to_ascii_lowercase()
    )) {
        return Err("附件不属于当前项目".into());
    }
    let file = text(a, "name");
    if file.is_empty()
        || file.starts_with('.')
        || file.contains(['/', ':', '\\'])
        || file.chars().any(char::is_control)
    {
        return Err("不支持此文件名".into());
    }
    Ok((
        url,
        file.to_owned(),
        a["size"].as_u64(),
        text(a, "digest").to_owned(),
    ))
}
fn save_unique(
    mut tmp: tempfile::NamedTempFile,
    dir: &Path,
    file: &str,
) -> Result<PathBuf, String> {
    let ext = Path::new(file)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    let base = file.strip_suffix(&ext).unwrap_or(file);
    for i in 0..1000 {
        let target = dir.join(if i == 0 {
            file.to_owned()
        } else {
            format!("{base} ({i}){ext}")
        });
        match tmp.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = e.file,
            Err(_) => return Err("保存失败，请检查下载目录权限".into()),
        }
    }
    Err("下载目录中同名文件过多".into())
}
#[cfg(target_os = "windows")]
fn windows_download_name_ok(name: &str) -> bool {
    if name.contains(['<', '>', '"', '|', '?', '*']) || name.ends_with(' ') || name.ends_with('.') {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end_matches(|c| c == ' ' || c == '.');
    let upper = stem.to_ascii_uppercase();
    !matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !(upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit())
}
#[cfg(target_os = "windows")]
fn mark_windows_download(path: &Path) -> Result<(), String> {
    let mut stream = path.as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    std::fs::write(
        PathBuf::from(stream),
        "[ZoneTransfer]\r\nZoneId=3\r\n[RepoSwell]\r\nDownloadedBy=RepoSwell\r\n",
    )
    .map_err(|_| "无法写入下载来源标记，未保存".to_string())
}
const CANCELLED: &str = "下载已取消";
#[tauri::command]
pub fn cancel_download(app: tauri::State<'_, App>, job: u64) -> bool {
    app.jobs.cancel_download(job)
}
#[tauri::command]
pub async fn download_asset(
    app: tauri::State<'_, App>,
    window: tauri::WebviewWindow,
    name: String,
    tag: String,
    id: u64,
    job: u64,
) -> Result<String, String> {
    let task = app.jobs.start(Kind::Download, job)?;
    let started = Instant::now();
    app.db.stat("download_start", 0);
    let work = async {
        let releases = github::release_list(&app, &name, false).await?;
        let (url, file, expected, digest) = asset(&name, array(&releases), &tag, id)?;
        #[cfg(target_os = "windows")]
        if !windows_download_name_ok(&file) {
            return Err("不支持此文件名".into());
        }
        let dir = match window.path().download_dir() {
            Ok(dir) => dir,
            Err(_) => platform::home_dir()
                .map(|home| home.join("Downloads"))
                .ok_or("未找到下载目录")?,
        };
        std::fs::create_dir_all(&dir).map_err(|_| "未找到下载目录")?;
        let response = public_get(&app, url, Duration::from_secs(3600)).await?;
        transfer(
            response,
            &dir,
            &file,
            expected,
            &digest,
            &task,
            |received, total, phase| {
                let _ = window.emit(
                    "download-progress",
                    json!({"job":job,"received":received,"total":total,"phase":phase}),
                );
            },
        )
        .await
    };
    let result = task.run(work).await;
    let result = task.finish_download(result);
    let event = match &result {
        Ok(_) => "download",
        Err(e) if e == CANCELLED => "download_cancel",
        Err(_) => "download_error",
    };
    app.db.stat(event, started.elapsed().as_millis() as u64);
    result
}
async fn transfer(
    mut response: Response,
    dir: &Path,
    file: &str,
    expected: Option<u64>,
    digest: &str,
    task: &Job<'_>,
    notify: impl Fn(u64, Option<u64>, &str),
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut tmp = tempfile::Builder::new()
        .prefix(".ga-")
        .suffix(".part")
        .tempfile_in(dir)
        .map_err(|_| "无法写入下载目录")?;
    let total = expected.or(response.content_length());
    let mut received = 0u64;
    let mut sha = Sha256::new();
    let mut tick = Instant::now();
    notify(0, total, "downloading");
    while let Some(chunk) = response.chunk().await.map_err(|_| "下载中断，请重试")? {
        if !task.running() {
            return Err(CANCELLED.into());
        }
        received += chunk.len() as u64;
        if expected.is_some_and(|len| received > len) {
            return Err("附件大小不符，请刷新重试".into());
        }
        sha.update(&chunk);
        tmp.write_all(&chunk)
            .map_err(|_| "写入失败，请检查剩余空间")?;
        if tick.elapsed() >= Duration::from_millis(120) {
            notify(received, total, "downloading");
            tick = Instant::now()
        }
    }
    notify(received, total, "verifying");
    if !task.running() {
        return Err(CANCELLED.into());
    }
    if total.is_some_and(|n| n != received) || received == 0 {
        return Err("文件未下载完整，请重试".into());
    }
    if let Some(hash) = digest.strip_prefix("sha256:") {
        if !format!("{:x}", sha.finalize()).eq_ignore_ascii_case(hash) {
            return Err("附件校验未通过，已丢弃".into());
        }
    }
    tmp.as_file().sync_all().map_err(|_| "写入下载文件失败")?;
    #[cfg(target_os = "macos")]
    {
        let stamp = format!("0083;{:x};RepoSwell;", chrono::Utc::now().timestamp());
        let marked = std::process::Command::new("/usr/bin/xattr")
            .args(["-w", "com.apple.quarantine", &stamp])
            .arg(tmp.path())
            .status();
        if !marked.is_ok_and(|s| s.success()) {
            return Err("无法设置 macOS 下载安全标记，未保存".into());
        }
    }
    task.begin_save()?;
    notify(received, total, "saving");
    let path = save_unique(tmp, dir, file)?;
    #[cfg(target_os = "windows")]
    if mark_windows_download(&path).is_err() {
        let _ = std::fs::remove_file(&path);
        return Err("无法写入下载来源标记，未保存".into());
    }
    Ok(path.file_name().unwrap().to_string_lossy().into_owned())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn release_notes_survive_normalization() {
        let body = "## 更新说明\n- **新增** 离线识别";
        assert_eq!(release(&json!({"body":body}))["body"], body);
        assert_eq!(release(&json!({"body":null}))["body"], "");
    }
    #[test]
    fn assets_are_scoped() {
        let a = release(
            &json!({"tag_name":"v1","assets":[{"name":"app.zip","id":2,"state":"uploaded","browser_download_url":"https://github.com/a/b/releases/download/v1/app.zip"}]}),
        );
        let list = [a];
        assert_eq!(asset("a/b", &list, "v1", 2).unwrap().1, "app.zip");
        assert!(asset("c/d", &list, "v1", 2).is_err());
        assert!(asset("a/b", &list, "v1", 3).is_err());
        assert_eq!(
            asset("a/b", &list, "v1", 0).unwrap().0.path(),
            "/a/b/archive/refs/tags/v1.zip"
        );
    }
    #[tokio::test]
    async fn verified_download_and_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let response = || -> Response { tauri::http::Response::new("sample".to_owned()).into() };
        let digest = format!("sha256:{}", crate::hash("sample"));
        let jobs = crate::jobs::Jobs::default();
        assert!(transfer(
            response(),
            dir.path(),
            "demo.zip",
            Some(6),
            "sha256:wrong",
            &jobs.start(Kind::Download, 1).unwrap(),
            |_, _, _| {}
        )
        .await
        .is_err());
        assert!(transfer(
            response(),
            dir.path(),
            "demo.zip",
            Some(7),
            &digest,
            &jobs.start(Kind::Download, 1).unwrap(),
            |_, _, _| {}
        )
        .await
        .is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        for name in ["demo.zip", "demo (1).zip"] {
            assert_eq!(
                transfer(
                    response(),
                    dir.path(),
                    "demo.zip",
                    Some(6),
                    &digest,
                    &jobs.start(Kind::Download, 1).unwrap(),
                    |_, _, _| {}
                )
                .await
                .unwrap(),
                name
            );
            assert_eq!(std::fs::read(dir.path().join(name)).unwrap(), b"sample");
            #[cfg(target_os = "macos")]
            assert!(std::process::Command::new("/usr/bin/xattr")
                .args(["-p", "com.apple.quarantine"])
                .arg(dir.path().join(name))
                .output()
                .unwrap()
                .status
                .success());
            #[cfg(target_os = "windows")]
            {
                let mut stream = dir.path().join(name).as_os_str().to_os_string();
                stream.push(":Zone.Identifier");
                let marker = std::fs::read_to_string(PathBuf::from(stream)).unwrap();
                assert!(marker.contains("ZoneId=3"));
            }
        }
    }
    #[tokio::test]
    async fn cancel_stalled_body_drops_partial_file_without_waiting_for_server() {
        use std::io::{BufRead, BufReader};
        let dir = tempfile::tempdir().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/asset", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let _ = BufReader::new(&socket)
                .lines()
                .map(Result::unwrap)
                .take_while(|l| !l.is_empty())
                .count();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\npartial"
            )
            .unwrap();
            let _ = rx.recv_timeout(Duration::from_secs(5));
        });
        let jobs = crate::jobs::Jobs::default();
        let task = jobs.start(Kind::Download, 1).unwrap();
        let other = jobs.start(Kind::Download, 2).unwrap();
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap();
        let transfer = task.run(transfer(
            response,
            dir.path(),
            "file.zip",
            None,
            "",
            &task,
            |_, _, _| {},
        ));
        let cancel = async {
            loop {
                let written = std::fs::read_dir(dir.path())
                    .unwrap()
                    .any(|e| e.unwrap().metadata().unwrap().len() == 7);
                if written {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(jobs.cancel_download(1));
            assert!(!jobs.cancel_download(1));
            assert!(other.running());
        };
        let (result, _) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(transfer, cancel)
        })
        .await
        .unwrap();
        assert_eq!(task.finish_download(result).unwrap_err(), CANCELLED);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        drop(tx);
        server.join().unwrap();
    }
    #[tokio::test]
    async fn cancellation_before_save_wins_but_cannot_revoke_published_files() {
        let jobs = crate::jobs::Jobs::default();
        let dir = tempfile::tempdir().unwrap();
        let response = || -> Response { tauri::http::Response::new("test".to_owned()).into() };
        let task = jobs.start(Kind::Download, 10).unwrap();
        let result = transfer(
            response(),
            dir.path(),
            "test.zip",
            Some(4),
            "",
            &task,
            |n, total, phase| {
                assert_eq!(total, Some(4));
                if phase == "verifying" {
                    assert_eq!(n, 4);
                    assert!(jobs.cancel_download(10));
                }
            },
        )
        .await;
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        let next = jobs.start(Kind::Download, 11).unwrap();
        let phases = std::cell::RefCell::new(Vec::new());
        let name = transfer(
            response(),
            dir.path(),
            "test.zip",
            None,
            "",
            &next,
            |_, _, phase| {
                phases.borrow_mut().push(phase.to_owned());
                if phase == "saving" {
                    assert!(!jobs.cancel_download(11));
                }
            },
        )
        .await
        .unwrap();
        assert_eq!(phases.into_inner(), ["downloading", "verifying", "saving"]);
        assert_eq!(std::fs::read(dir.path().join(name)).unwrap(), b"test");
        assert!(!jobs.cancel_download(11));
    }
    #[test]
    fn never_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["demo.zip", "demo (1).zip"] {
            let tmp = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
            assert_eq!(
                save_unique(tmp, dir.path(), "demo.zip").unwrap(),
                dir.path().join(name)
            );
        }
    }
}
