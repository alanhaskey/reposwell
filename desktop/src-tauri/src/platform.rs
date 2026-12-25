//! Host-platform helpers shared by the portable Windows/Linux paths.
//! macOS keeps its native modules; only the OS differences live here.
use std::path::{Path, PathBuf};

/// Stable platform identifier exposed to the WebView (`macos`, `windows`, `linux`).
pub fn name() -> &'static str {
    std::env::consts::OS
}

pub fn home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Some(profile) = std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(profile));
        }
        if let (Some(drive), Some(path)) =
            (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH"))
        {
            return Some(PathBuf::from(drive).join(path));
        }
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Expand a leading `~`, `~/` or `~\` against the current user's home directory.
pub fn expand_home(value: &str) -> PathBuf {
    let rest = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
        .or_else(|| (value == "~").then_some(""));
    match (rest, home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(value),
    }
}

/// A configured command is a path if it contains a separator or starts with `~`.
pub fn path_like(value: &str) -> bool {
    value.contains('/')
        || value.contains('\\')
        || value.starts_with('~')
        || Path::new(value).is_absolute()
}

fn executable_names(name: &str) -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        if Path::new(name).extension().is_some() {
            return vec![name.to_owned()];
        }
        // PATH on Windows is ambiguous for npm/pnpm shims; prefer native PE files
        // and then the command shims, independent of the caller's PATHEXT order.
        let mut names = vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
        ];
        for extension in ["com"] {
            let candidate = format!("{name}.{extension}");
            if !names.contains(&candidate) {
                names.push(candidate);
            }
        }
        names.push(name.to_owned());
        names
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![name.to_owned()]
    }
}

pub fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    find_in_dirs(name, std::env::split_paths(&path))
}

/// Find a command in an explicit list of directories, honoring Windows
/// executable extensions when `name` has no extension.
pub fn find_in_dirs(name: &str, dirs: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    for dir in dirs {
        for candidate in executable_names(name) {
            let path = dir.join(candidate);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

/// Resolve a user-configured executable. Relative command names search PATH;
/// explicit paths accept `~` and, on Windows, an omitted extension.
pub fn resolve_program(value: &str) -> Result<PathBuf, String> {
    let value = value.trim().trim_matches('"');
    if value.is_empty() || value.contains(['\n', '\r', '\0']) {
        return Err("可执行文件路径无效".into());
    }
    if path_like(value) {
        let path = expand_home(value);
        if path.is_file() {
            return Ok(path);
        }
        if path.extension().is_none() {
            if let (Some(parent), Some(file)) = (path.parent(), path.file_name()) {
                if let Some(file) = file.to_str() {
                    for name in executable_names(file) {
                        let candidate = parent.join(name);
                        if candidate.is_file() {
                            return Ok(candidate);
                        }
                    }
                }
            }
        }
        return Err(format!("无法找到可执行文件：{value}"));
    }
    find_in_path(value).ok_or_else(|| format!("无法在 PATH 中找到命令：{value}"))
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[cfg(target_os = "windows")]
pub fn is_batch_script(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[cfg(not(target_os = "windows"))]
pub fn is_batch_script(_path: &Path) -> bool {
    false
}

/// Convert a resolved executable into the process and leading arguments needed
/// to launch it. Windows command shims (`.cmd`/`.bat`, common for npm CLIs)
/// cannot be started by CreateProcess directly and run through `cmd.exe`.
pub fn command_parts(program: PathBuf) -> (PathBuf, Vec<std::ffi::OsString>) {
    #[cfg(target_os = "windows")]
    {
        if is_batch_script(&program) {
            let shell = std::env::var_os("COMSPEC")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("cmd.exe"));
            return (
                shell,
                vec![
                    std::ffi::OsString::from("/D"),
                    std::ffi::OsString::from("/C"),
                    std::ffi::OsString::from("call"),
                    program.into_os_string(),
                ],
            );
        }
    }
    (program, Vec::new())
}

/// Open an allow-listed URL in the user's default browser without using a shell.
pub fn open_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return std::process::Command::new("/usr/bin/open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开链接".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        open::that_detached(url).map_err(|_| "无法打开链接".to_string())
    }
}

/// Open a local update package only after the updater has verified its path and
/// checksum. The frontend never supplies a filesystem path to this helper.
pub fn open_path(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return std::process::Command::new("/usr/bin/open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开更新包".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        open::that_detached(path).map_err(|_| "无法打开更新包".to_string())
    }
}

pub fn git_program() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        return PathBuf::from("/usr/bin/git");
    }
    #[cfg(target_os = "windows")]
    {
        let mut candidates = Vec::new();
        for (var, suffix) in [
            ("ProgramFiles", r"Git\cmd\git.exe"),
            ("ProgramFiles(x86)", r"Git\cmd\git.exe"),
            ("LOCALAPPDATA", r"Programs\Git\cmd\git.exe"),
        ] {
            if let Some(root) = std::env::var_os(var).filter(|v| !v.is_empty()) {
                candidates.push(PathBuf::from(root).join(suffix));
            }
        }
        for candidate in candidates {
            if candidate.is_file() {
                return candidate;
            }
        }
        return find_in_path("git").unwrap_or_else(|| PathBuf::from("git"));
    }
    #[cfg(target_os = "linux")]
    {
        return find_in_path("git").unwrap_or_else(|| PathBuf::from("git"));
    }
}

/// Git configuration files are disabled with a null device on Unix and `NUL` on Windows.
#[allow(dead_code)]
pub fn null_device() -> &'static str {
    if cfg!(target_os = "windows") {
        "NUL"
    } else {
        "/dev/null"
    }
}

/// Windows' canonical paths use the `\\?\` verbatim prefix, which is not accepted
/// by many Node/CLI consumers. Keep the ordinary absolute path when possible.
pub fn canonicalize(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    #[cfg(target_os = "windows")]
    {
        let text = canonical.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{unc}")));
        }
        if let Some(plain) = text.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(plain));
        }
    }
    Ok(canonical)
}

#[cfg(target_os = "windows")]
pub fn hide_console_std(command: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[cfg(not(target_os = "windows"))]
pub fn hide_console_std(_command: &mut std::process::Command) {}

#[cfg(target_os = "windows")]
pub fn hide_console_tokio(command: &mut tokio::process::Command) {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
pub fn hide_console_tokio(_command: &mut tokio::process::Command) {}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn batch_script_runs_with_spaced_path_and_arguments() {
        let dir = tempfile::Builder::new()
            .prefix("repo swell test ")
            .tempdir()
            .unwrap();
        let script = dir.path().join("fake cli.cmd");
        std::fs::write(
            &script,
            "@echo off\r\nif not \"%~1\"==\"\" echo first=%~1\r\necho stdin:\r\nmore\r\n",
        )
        .unwrap();
        let (program, prefix) = command_parts(script);
        let mut command = tokio::process::Command::new(program);
        command.args(prefix).arg("hello world");
        command.stdin(std::process::Stdio::piped());
        command.stdout(std::process::Stdio::piped());
        command.stderr(std::process::Stdio::piped());
        let mut child = command.spawn().unwrap();
        {
            use tokio::io::AsyncWriteExt;
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(b"from-stdin\n").await.unwrap();
        }
        let output = child.wait_with_output().await.unwrap();
        assert!(
            output.status.success(),
            "stderr={}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("first=hello world"), "{stdout}");
        assert!(stdout.contains("from-stdin"), "{stdout}");
    }
}
