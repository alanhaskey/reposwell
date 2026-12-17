//! Only an explicit user action verifies the saved account. No tokens, endpoint URLs,
//! response bodies or account details (except the login on success) cross IPC.
use super::*;
use reqwest::RequestBuilder;
use store::Config;

#[tauri::command]
pub async fn verify_github(app: State<'_, App>) -> Result<Value, String> {
    verify(&app, Platform::Github).await
}
#[tauri::command]
pub async fn verify_gitee(app: State<'_, App>) -> Result<Value, String> {
    verify(&app, Platform::Gitee).await
}
async fn verify(app: &App, platform: Platform) -> Result<Value, String> {
    let cfg = app.db.platform_config(platform, false)?;
    let url = match platform {
        Platform::Github => "https://api.github.com/user",
        Platform::Gitee => "https://gitee.com/api/v5/user",
    };
    verify_account(app.http.get(url), platform, &cfg).await
}
async fn verify_account(
    req: RequestBuilder,
    platform: Platform,
    cfg: &Config,
) -> Result<Value, String> {
    let label = platform.label();
    let token = match platform {
        Platform::Github => &cfg.token,
        Platform::Gitee => &cfg.gitee_token,
    };
    if token.is_empty() {
        return Err(format!("没有读到 {label} Token，请先保存后再验证"));
    }
    if token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!(
            "请只填写 {label} Token，不要包含 Bearer 前缀或空格"
        ));
    }
    let req = match platform {
        Platform::Github => github::authenticate(req, cfg),
        Platform::Gitee => gitee::authenticate(req, cfg),
    };
    let response = req
        .header("Cache-Control", "no-store")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| format!("连接 {label} 失败，暂时无法验证，请检查网络后重试"))?;
    match response.status().as_u16() {
        200 => (),
        401 => {
            return Err(format!(
                "{label} 未接受该 Token（401），请检查是否已失效或填写错误"
            ))
        }
        403 => {
            return Err(format!(
                "{label} 拒绝读取账号（403），请检查用户资料读取权限或访问限制"
            ))
        }
        429 => return Err(format!("{label} 请求过于频繁（429），请稍后重试")),
        status => return Err(format!("{label} 暂时无法验证（{status}），请稍后重试")),
    }
    let bytes = limited(response, 128 * 1024).await?;
    let user: Value = serde_json::from_slice(&bytes)
        .map_err(|_| format!("{label} 账号响应异常，未能确认授权"))?;
    let login = text(&user, "login");
    if user["id"].as_u64().unwrap_or(0) == 0
        || login.is_empty()
        || login.len() > 160
        || !login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        || login == token
    {
        return Err(format!("{label} 未返回有效账号，未能确认授权"));
    }
    Ok(json!({"login":login}))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    #[tokio::test]
    async fn only_authenticated_identity_is_returned() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        for platform in [Platform::Github, Platform::Gitee] {
            let mut cfg = Config {
                gitee_token: "fixture-only".into(),
                token: "wrong-host".into(),
                ..Default::default()
            };
            if platform == Platform::Github {
                std::mem::swap(&mut cfg.token, &mut cfg.gitee_token);
            }
            let path = match platform {
                Platform::Github => "/user",
                Platform::Gitee => "/api/v5/user",
            };
            for (status, body, expected) in [
                (
                    200,
                    r#"{"id":20,"login":"example-user","email":"private"}"#,
                    "ok",
                ),
                (200, r#"{"login":"missing-id"}"#, "未能确认"),
                (200, "<html>", "未能确认"),
                (401, "fixture-only", "401"),
                (403, "fixture-only", "403"),
                (429, "fixture-only", "429"),
                (302, "fixture-only", "302"),
                (503, "fixture-only", "503"),
            ] {
                let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                let url = format!("http://{}{path}", listener.local_addr().unwrap());
                let server = std::thread::spawn(move || {
                    let (mut c, _) = listener.accept().unwrap();
                    let headers = BufReader::new(&c)
                        .lines()
                        .map(Result::unwrap)
                        .take_while(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n")
                        .to_lowercase();
                    assert!(headers.starts_with(&format!("get {path} http/")));
                    assert!(headers.contains("authorization: bearer fixture-only"));
                    assert!(!headers.contains("wrong-host"));
                    write!(c,"HTTP/1.1 {status} Mock\r\nLocation: /not-allowed\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
                });
                let result = verify_account(app.http.get(url), platform, &cfg).await;
                server.join().unwrap();
                if expected == "ok" {
                    assert_eq!(result.unwrap(), json!({"login":"example-user"}));
                } else {
                    let error = result.unwrap_err();
                    assert!(error.contains(expected));
                    assert!(!error.contains("fixture-only"));
                }
            }
            let empty = app.db.platform_config(platform, false).unwrap();
            assert!(
                verify_account(app.http.get("http://127.0.0.1:1"), platform, &empty)
                    .await
                    .unwrap_err()
                    .contains("先保存")
            );
        }
    }
}
