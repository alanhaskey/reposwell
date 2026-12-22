//! Git writes progress to stderr, usually separated by CR, not LF. Never
//! forward arbitrary text: it may include local paths, URLs or remote output.
use std::{
    io::{BufReader, Read},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Progress {
    pub stage: &'static str,
    pub message: &'static str,
    pub percent: Option<u8>,
}
pub const PREPARING: Progress = Progress {
    stage: "preparing",
    message: "正在连接",
    percent: None,
};
pub const SAVING: Progress = Progress {
    stage: "saving",
    message: "正在保存",
    percent: None,
};
const STEPS: [(&str, &str, &str); 6] = [
    ("Counting objects:", "counting", "统计对象"),
    ("Compressing objects:", "compressing", "压缩对象"),
    ("Receiving objects:", "receiving", "接收对象"),
    ("Resolving deltas:", "resolving", "解析差异"),
    ("Updating files:", "checkout", "检出文件"),
    ("Checking out files:", "checkout", "检出文件"),
];

pub fn read(stderr: impl Read, report: impl Fn(Progress)) -> Option<&'static str> {
    let mut last = None;
    let mut sent = Instant::now();
    let mut failure = None;
    let mut line = Vec::with_capacity(512);
    let mut bytes = BufReader::new(stderr).bytes();
    // Flush the last unterminated record at EOF, too.
    loop {
        let next = bytes.next();
        if let Some(Ok(b)) = next {
            if b != b'\r' && b != b'\n' {
                if line.len() < 512 {
                    line.push(b);
                }
                continue;
            }
        }
        let raw = String::from_utf8_lossy(&line);
        let text = raw.strip_prefix("remote: ").unwrap_or(&raw).trim();
        if text.starts_with("fatal: Remote branch ") {
            failure = Some("远程分支不存在，请刷新后重试");
        } else if text.contains("No space left on device") {
            failure = Some("磁盘空间不足，请更换文件夹");
        } else if text.contains("Could not resolve host") || text.contains("Failed to connect") {
            failure = Some("无法连接仓库，请检查网络");
        } else if text.contains("xcode-select:") || text.contains("invalid active developer path") {
            failure = Some("请先安装或修复 Git 命令行工具");
        }
        for (index, (prefix, stage, message)) in STEPS.iter().enumerate() {
            let Some(rest) = text.strip_prefix(prefix) else {
                continue;
            };
            let percent = rest
                .trim_start()
                .split_once('%')
                .and_then(|(n, _)| n.parse::<u8>().ok())
                .filter(|&p| p <= 100);
            // A remote may repeat lines or send them after our local Git has moved on.
            if last.is_none_or(|prev| (index, percent) > prev) {
                // Fast packs may report 100 updates in one pipe read. Keep
                // the first and last value of each phase, not a WebView backlog.
                let new_stage = last.is_none_or(|(i, _)| i != index);
                last = Some((index, percent));
                if new_stage || percent == Some(100) || sent.elapsed() >= Duration::from_millis(80)
                {
                    report(Progress {
                        stage,
                        message,
                        percent,
                    });
                    sent = Instant::now();
                }
            }
            break;
        }
        line.clear();
        if !matches!(next, Some(Ok(_))) {
            break;
        }
    }
    failure
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cr_lf_and_eof_progress_is_monotone_per_stage_and_never_relays_stderr() {
        let emitted = std::cell::RefCell::new(Vec::new());
        let lines = b"Cloning into '/local/hidden'...\nremote: Counting objects: 7, done.\nremote: Compressing objects: 100% (3/3)\rReceiving objects:  12% (1/8), hidden\rReceiving objects: 12%\rReceiving objects: 8%\rremote: Counting objects: 100%\nReceiving objects: 100%, done.\r\nResolving deltas: 200%\rUpdating files:  25%";
        assert_eq!(read(&lines[..], |p| emitted.borrow_mut().push(p)), None);
        let events = emitted.into_inner();
        assert!(!format!("{events:?}").contains("hidden"));
        assert_eq!(
            events
                .iter()
                .map(|p| (p.stage, p.percent))
                .collect::<Vec<_>>(),
            [
                ("counting", None),
                ("compressing", Some(100)),
                ("receiving", Some(12)),
                ("receiving", Some(100)),
                ("resolving", None),
                ("checkout", Some(25))
            ]
        );
    }
}
