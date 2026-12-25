//! Local, cancellable clone jobs. Repository URLs are derived from validated IDs.
use super::*;
#[cfg(unix)]
use std::{
    ffi::CString,
    os::unix::{ffi::OsStrExt, process::CommandExt},
};
use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
};
#[cfg(target_os = "macos")]
pub mod picker;
#[cfg(not(target_os = "macos"))]
#[path = "clone_repo/picker_portable.rs"]
pub mod picker;
mod progress;

const RUNNING: u8 = 0;
const CANCELLED: u8 = 1;
const SAVING: u8 = 2;
const CANCEL_MESSAGE: &str = "克隆已取消";
const EXISTS: &str = "目标文件夹已存在，请选择其他位置";

#[tauri::command]
pub fn cancel_clone(app: State<'_, App>, job: u64) -> bool {
    app.clone_jobs
        .lock()
        .unwrap()
        .get(&job)
        .is_some_and(|flag| {
            flag.compare_exchange(RUNNING, CANCELLED, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
        })
}
fn clone_url(repo: Repo<'_>) -> String {
    match repo.platform {
        Platform::Github => format!("https://github.com/{}.git", repo.id),
        Platform::Gitee => format!(
            "https://gitee.com/{}.git",
            repo.id.trim_start_matches("gitee:")
        ),
    }
}
#[tauri::command]
pub async fn clone_repo(
    app: tauri::AppHandle,
    state: State<'_, App>,
    name: String,
    branch: String,
    job: u64,
    folder: String,
) -> Result<Value, String> {
    let repo = Repo::parse(&name)?;
    provider::check_ref(&branch)?;
    let remote = clone_url(repo);
    let root = PathBuf::from(&folder);
    if !root.is_absolute() || folder != state.db.last_clone_folder() || !root.is_dir() {
        return Err("请重新选择保存文件夹".into());
    }
    let leaf = repo.id.trim_start_matches("gitee:").replace('/', "-");
    let target = root.join(&leaf);
    let cancel = Arc::new(AtomicU8::new(RUNNING));
    {
        let mut jobs = state.clone_jobs.lock().unwrap();
        if jobs.contains_key(&job) {
            return Err("克隆任务已在运行".into());
        }
        jobs.insert(job, cancel.clone());
    }
    state.db.stat("clone_start", 0);
    let started = Instant::now();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        run_clone(&remote, &branch, &target, &cancel, |p| {
            let _ = app.emit(
                "clone-progress",
                json!({"job":job, "stage":p.stage, "message":p.message, "percent":p.percent}),
            );
        })?;
        Ok(json!({"path":target,"folder":leaf,"branch":branch}))
    })
    .await
    .unwrap_or_else(|_| Err("克隆任务异常退出".into()));
    let flag = state.clone_jobs.lock().unwrap().remove(&job);
    let result = if flag.is_some_and(|c| c.load(Ordering::Acquire) == CANCELLED) {
        Err(CANCEL_MESSAGE.into())
    } else {
        result
    };
    let event = match &result {
        Ok(_) => "clone",
        Err(e) if e == CANCEL_MESSAGE => "clone_cancel",
        Err(_) => "clone_error",
    };
    state.db.stat(event, started.elapsed().as_millis() as u64);
    result
}

fn run_clone(
    remote: &str,
    branch: &str,
    target: &Path,
    cancel: &AtomicU8,
    report: impl Fn(progress::Progress) + Sync,
) -> Result<(), String> {
    if target.symlink_metadata().is_ok() {
        return Err(EXISTS.into());
    }
    if cancel.load(Ordering::Acquire) == CANCELLED {
        return Err(CANCEL_MESSAGE.into());
    }
    report(progress::PREPARING);
    // Staging owns only a fresh, private directory beside the target. Every
    // exit path (including spawn and wait errors) drops the partial checkout.
    let staging = tempfile::Builder::new()
        .prefix(".reposwell-clone-")
        .tempdir_in(target.parent().ok_or("保存目录无效")?)
        .map_err(|_| "无法创建临时目录，请检查文件夹权限")?;
    let temp = staging.path().join("checkout");
    let empty_config = staging.path().join("empty.gitconfig");
    std::fs::write(&empty_config, b"").map_err(|_| "无法创建临时 Git 配置")?;
    let no_hooks = staging.path().join("no-hooks");
    std::fs::create_dir(&no_hooks).map_err(|_| "无法创建临时 Git 配置")?;
    let mut command = Command::new(platform::git_program());
    command
        .current_dir(staging.path())
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_GLOBAL", &empty_config)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-c")
        .arg("credential.helper=")
        .arg("-c")
        .arg(format!("core.hooksPath={}", no_hooks.display()))
        .args([
            "clone",
            "--progress",
            "--single-branch",
            "--branch",
            branch,
            "--",
            remote,
        ])
        .arg(&temp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(target_os = "windows")]
    platform::hide_console_std(&mut command);
    let mut child = command
        .spawn()
        .map_err(|_| "无法启动 Git，请确认系统已安装 Git")?;
    let stderr = child.stderr.take().expect("piped stderr");
    // Drain stderr concurrently: waiting for a newline blocks cancellation on
    // a stalled connection, and waiting for exit first can fill the pipe.
    let (status, failure) = std::thread::scope(|scope| {
        let reader = scope.spawn(|| progress::read(stderr, &report));
        let status = wait_git(&mut child, cancel);
        (status, reader.join().unwrap_or(None))
    });
    if !status? {
        return Err(failure.unwrap_or("克隆失败，请检查网络、仓库和分支").into());
    }
    if cancel
        .compare_exchange(RUNNING, SAVING, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(CANCEL_MESSAGE.into());
    }
    report(progress::SAVING);
    publish(&temp, target)
}

fn wait_git(child: &mut Child, cancel: &AtomicU8) -> Result<bool, String> {
    loop {
        let cancelled = cancel.load(Ordering::Acquire) == CANCELLED;
        if !cancelled {
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status.success()),
                Ok(None) => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(_) => (),
            }
        }
        // process_group(0) starts a new group for Git and its transport/pack
        // helpers. Stop them together before waiting for the stderr reader.
        #[cfg(unix)]
        unsafe {
            libc::killpg(child.id() as libc::pid_t, libc::SIGKILL);
        }
        #[cfg(target_os = "windows")]
        {
            let mut killer = Command::new("taskkill");
            killer.args(["/PID", &child.id().to_string(), "/T", "/F"]);
            platform::hide_console_std(&mut killer);
            let _ = killer
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = child.kill();
        let _ = child.wait();
        return Err(if cancelled {
            CANCEL_MESSAGE
        } else {
            "读取 Git 状态失败"
        }
        .into());
    }
}

#[cfg(target_os = "macos")]
fn publish(temp: &Path, target: &Path) -> Result<(), String> {
    let path = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| "保存目录无效");
    let (from, to) = (path(temp)?, path(target)?);
    // Ordinary rename can replace a directory created during the transfer.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(());
    }
    if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        return Err(EXISTS.into());
    }
    Err("无法保存克隆结果，请检查文件夹权限".into())
}
#[cfg(target_os = "linux")]
fn publish(temp: &Path, target: &Path) -> Result<(), String> {
    let path = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| "保存目录无效");
    let (from, to) = (path(temp)?, path(target)?);
    // Linux has no renamex_np; renameat2 with RENAME_NOREPLACE gives the same
    // atomic, never-overwrite guarantee and fails instead of falling back.
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        return Ok(());
    }
    if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        return Err(EXISTS.into());
    }
    Err("无法保存克隆结果，请检查文件夹权限".into())
}
#[cfg(target_os = "windows")]
fn publish(temp: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: u32,
        ) -> i32;
    }
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let (from, to) = (wide(temp), wide(target));
    // Without MOVEFILE_REPLACE_EXISTING this is the Windows equivalent of an
    // exclusive directory rename: an existing target is never replaced.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } != 0 {
        return Ok(());
    }
    if target.symlink_metadata().is_ok() {
        return Err(EXISTS.into());
    }
    Err("无法保存克隆结果，请检查文件夹权限".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::Mutex};

    fn git(path: &Path, args: &[&str]) -> String {
        let r = Command::new(platform::git_program())
            .current_dir(path)
            .env("GIT_CONFIG_GLOBAL", platform::null_device())
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Fixture",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(r.status.success(), "fixture Git failed: {args:?}");
        String::from_utf8(r.stdout).unwrap()
    }
    #[test]
    fn clones_selected_branch_with_real_git_progress_and_never_overwrites() {
        let d = tempfile::tempdir().unwrap();
        let source = d.path().join("source");
        fs::create_dir(&source).unwrap();
        git(&source, &["init", "-b", "main"]);
        fs::write(source.join("file"), "main").unwrap();
        git(&source, &["add", "."]);
        git(&source, &["commit", "-m", "main"]);
        git(&source, &["checkout", "-b", "release/test"]);
        fs::write(source.join("file"), "selected").unwrap();
        git(&source, &["commit", "-am", "release"]);
        git(&source, &["checkout", "main"]);
        let remote = reqwest::Url::from_directory_path(&source).unwrap();
        let target = d.path().join("克隆 测试");
        let events = Mutex::new(Vec::new());
        let flag = AtomicU8::new(RUNNING);
        run_clone(remote.as_str(), "release/test", &target, &flag, |p| {
            events.lock().unwrap().push(p)
        })
        .unwrap();
        let events = events.into_inner().unwrap();
        assert_eq!(events.first(), Some(&progress::PREPARING));
        assert!(
            events
                .iter()
                .any(|p| p.stage == "receiving" && p.percent == Some(100)),
            "{events:?}"
        );
        assert_eq!(events.last(), Some(&progress::SAVING));
        assert_eq!(flag.load(Ordering::Acquire), SAVING);
        assert_eq!(
            git(&target, &["branch", "--show-current"]).trim(),
            "release/test"
        );
        assert_eq!(fs::read_to_string(target.join("file")).unwrap(), "selected");
        assert_eq!(
            run_clone(
                remote.as_str(),
                "main",
                &target,
                &AtomicU8::new(RUNNING),
                |_| {}
            )
            .unwrap_err(),
            EXISTS
        );
        assert_eq!(fs::read_to_string(target.join("file")).unwrap(), "selected");
        let bad = d.path().join("bad");
        assert!(run_clone(
            remote.as_str(),
            "missing",
            &bad,
            &AtomicU8::new(RUNNING),
            |_| {}
        )
        .is_err());
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 2);
    }
    #[test]
    fn directory_created_at_publication_is_not_replaced() {
        let d = tempfile::tempdir().unwrap();
        let source = d.path().join("source");
        let target = d.path().join("already-here");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("marker"), "test").unwrap();
        fs::create_dir(&target).unwrap();
        assert_eq!(publish(&source, &target).unwrap_err(), EXISTS);
        assert!(source.join("marker").exists());
        assert!(!target.join("marker").exists());
    }
    #[test]
    fn cancel_stalled_git_and_transport_without_leaving_files() {
        use std::net::TcpListener;
        let d = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let remote = format!("http://{}/test.git", listener.local_addr().unwrap());
        let flag = Arc::new(AtomicU8::new(RUNNING));
        let cancel = flag.clone();
        let target = d.path().join("final");
        let handle =
            std::thread::spawn(move || run_clone(&remote, "main", &target, &cancel, |_| {}));
        let start = Instant::now();
        let stalled = loop {
            if let Ok((socket, _)) = listener.accept() {
                break socket;
            }
            assert!(
                !handle.is_finished() && start.elapsed() < Duration::from_secs(5),
                "Git did not reach local fixture"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        flag.store(CANCELLED, Ordering::Release);
        let start = Instant::now();
        while !handle.is_finished() && start.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(
            handle.is_finished(),
            "cancel should not wait for the server"
        );
        drop(stalled);
        assert_eq!(handle.join().unwrap().unwrap_err(), CANCEL_MESSAGE);
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0);
    }
    #[test]
    fn clone_urls_are_fixed_to_public_platform_hosts() {
        assert_eq!(
            clone_url(Repo::parse("gitee:me/repo").unwrap()),
            "https://gitee.com/me/repo.git"
        );
        assert_eq!(
            clone_url(Repo::parse("me/repo").unwrap()),
            "https://github.com/me/repo.git"
        );
    }
}
