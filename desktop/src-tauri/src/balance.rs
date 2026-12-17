use super::*;

// The webview cannot choose a balance URL or provide its own credentials.
pub fn supported(base: &str) -> bool {
    matches!(
        base,
        "https://api.deepseek.com" | "https://api.deepseek.com/v1"
    )
}

fn parse(data: &Value) -> Result<Value, String> {
    const INVALID: &str = "余额返回格式异常";
    let available = data["is_available"].as_bool().ok_or(INVALID)?;
    let mut accounts = Vec::new();
    for info in array(&data["balance_infos"]) {
        let currency = text(info, "currency");
        if !matches!(currency, "CNY" | "USD") {
            return Err(INVALID.into());
        }
        let mut row = json!({"currency":currency});
        for (field, name) in [
            ("total_balance", "total"),
            ("granted_balance", "grant"),
            ("topped_up_balance", "paid"),
        ] {
            let amount = text(info, field);
            if amount.len() > 32 || !amount.parse::<f64>().is_ok_and(f64::is_finite) {
                return Err(INVALID.into());
            }
            row[name] = json!(amount);
        }
        accounts.push(row);
    }
    if accounts.is_empty() {
        return Err(INVALID.into());
    }
    Ok(json!({"available":available,"accounts":accounts}))
}

#[tauri::command]
pub async fn account_balance(app: State<'_, App>) -> Result<Value, String> {
    let key = app.db.balance_key()?;
    fetch(app.http.get("https://api.deepseek.com/user/balance"), key).await
}

async fn fetch(request: reqwest::RequestBuilder, key: String) -> Result<Value, String> {
    let response = request
        .bearer_auth(key)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| "无法连接 DeepSeek，请重试")?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("请检查已保存的 API Key 和权限".into()),
        429 => return Err("查询过于频繁，请稍后再试".into()),
        status => return Err(format!("余额查询失败（{status}）")),
    }
    let bytes = limited(response, 32_768).await?;
    parse(&serde_json::from_slice(&bytes).map_err(|_| "余额返回格式异常")?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn balance_provider_and_binding() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        assert!(supported("https://api.deepseek.com/v1"));
        assert_eq!(db.settings()["canQueryBalance"], true);
        assert!(db.balance_key().is_err());
        for base in [
            "https://api.deepseek.com.example.org",
            "https://api.deepseek.com:8080",
            "https://proxy.invalid/v1",
            "http://api.deepseek.com",
        ] {
            db.set("endpoint", base).unwrap();
            db.set("key_host", base).unwrap();
            assert_eq!(db.settings()["canQueryBalance"], false);
            assert_eq!(db.balance_key().unwrap_err(), "此接口暂不支持查询余额");
        }
    }
    #[tokio::test]
    async fn mock_balance_http_and_redirect() {
        use std::io::{BufRead, BufReader, Write};
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        for status in [200, 302, 401] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/user/balance", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                assert!(lines.next().unwrap().starts_with("GET /user/balance "));
                assert!(lines
                    .take_while(|line| !line.is_empty())
                    .any(|line| line.eq_ignore_ascii_case("authorization: Bearer fixture")));
                let body = if status == 200 {
                    r#"{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"3.00","granted_balance":"1.00","topped_up_balance":"2.00"}]}"#
                } else {
                    "do not display this body"
                };
                write!(stream,"HTTP/1.1 {status} Mock\r\nLocation: /other\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            });
            let result = fetch(app.http.get(url), "fixture".into()).await;
            server.join().unwrap();
            match status {
                200 => assert_eq!(result.unwrap()["accounts"][0]["total"], "3.00"),
                302 => assert_eq!(result.unwrap_err(), "余额查询失败（302）"),
                _ => assert_eq!(result.unwrap_err(), "请检查已保存的 API Key 和权限"),
            }
        }
    }
    #[test]
    fn only_known_money_fields() {
        let mut v = json!({"is_available":false,"balance_infos":[{"currency":"CNY","total_balance":"0.00","granted_balance":"0.00","topped_up_balance":"0.00","debug":"omit"},{"currency":"USD","total_balance":"1.2300","granted_balance":"0","topped_up_balance":"1.2300"}]});
        let result = parse(&v).unwrap();
        assert_eq!(result["available"], false);
        assert_eq!(result["accounts"][1]["total"], "1.2300");
        assert!(!result.to_string().contains("omit"));
        v["balance_infos"][0]["total_balance"] = json!("NaN");
        assert!(parse(&v).is_err());
        assert!(parse(&json!({})).is_err());
    }
}
