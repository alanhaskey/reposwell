//! Visible README media and user-initiated previews share a bounded anonymous loader.
//! Gitee raw files and GitHub downloads use different origin/redirect policies.
use crate::{download::public_get, App, Platform, Repo};
use std::time::Duration;
const MAX_BYTES: usize = 128 * 1024 * 1024;
fn media_url(name: &str, raw: &str) -> Result<reqwest::Url, String> {
    let repo = Repo::parse(name)?;
    if raw.len() > 2048 || raw.contains('\\') || raw.chars().any(char::is_control) {
        return Err("媒体地址无效".into());
    }
    let mut url = reqwest::Url::parse(raw).map_err(|_| "媒体地址无效")?;
    let path = url.path().to_ascii_lowercase();
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || ["%2f", "%5c", "%00"].iter().any(|s| path.contains(s))
        || path.ends_with(".svg")
    {
        return Err("不支持此媒体地址".into());
    }
    let allowed = match (repo.platform, url.host_str()) {
        (Platform::Github, Some("raw.githubusercontent.com")) => {
            path.starts_with(&format!("/{}/", name.to_ascii_lowercase()))
        }
        (Platform::Github, Some("github.com")) => {
            path.starts_with("/user-attachments/assets/") && path.split('/').count() == 4
        }
        (Platform::Github, Some("user-images.githubusercontent.com")) => true,
        (Platform::Gitee, Some("gitee.com")) => {
            let slug = name.strip_prefix("gitee:").unwrap();
            let prefix = format!("/{}/", slug.to_ascii_lowercase());
            let rest = path
                .strip_prefix(&prefix)
                .and_then(|v| v.strip_prefix("blob/").or_else(|| v.strip_prefix("raw/")))
                .ok_or("仅允许当前 Gitee 仓库的媒体")?;
            if !rest.contains('/') || rest.split('/').any(str::is_empty) {
                return Err("媒体路径缺少分支或文件名".into());
            }
            // Preserve case and percent-encoded names, replacing only the route component.
            let tail = &url.path()[url.path().len() - rest.len()..];
            url.set_path(&format!("/{slug}/raw/{tail}"));
            true
        }
        _ => false,
    };
    if !allowed {
        return Err("仅支持当前仓库及平台允许的公开媒体".into());
    }
    Ok(url)
}
// Gitee signs the very same raw path on its content host. Only trust this one hop,
// never a signed address supplied by the WebView. Never return the signature to IPC.
fn gitee_redirect(origin: &reqwest::Url, location: &str) -> Result<reqwest::Url, String> {
    const UNSAFE: &str = "Gitee 媒体跳转地址不受支持，请在原站查看";
    let dest = origin.join(location).map_err(|_| UNSAFE)?;
    if origin.host_str() != Some("gitee.com")
        || dest.scheme() != "https"
        || dest.host_str() != Some("raw.giteeusercontent.com")
        || dest.port().is_some()
        || !dest.username().is_empty()
        || dest.password().is_some()
        || dest.fragment().is_some()
        || dest.path() != origin.path()
        || location.contains('\\')
        || location.chars().any(char::is_control)
    {
        return Err(UNSAFE.into());
    }
    let mut params = dest.query_pairs();
    if !matches!(params.next(),Some((k,v)) if k=="signature" && !v.is_empty())
        || params.next().is_some()
    {
        return Err(UNSAFE.into());
    }
    Ok(dest)
}
async fn fetch_media(app: &App, url: reqwest::Url) -> Result<reqwest::Response, String> {
    let timeout = Duration::from_secs(90);
    if url.host_str() != Some("gitee.com") {
        return public_get(app, url, timeout).await;
    }
    // The shared client does not automatically follow redirects or attach credentials.
    // Build a fresh, anonymous GET for the CDN instead of forwarding any headers.
    let get = |target: reqwest::Url| app.http.get(target).timeout(timeout).send();
    let mut response = get(url.clone())
        .await
        .map_err(|_| "连接 Gitee 媒体服务失败")?;
    if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or("Gitee 未提供有效的媒体跳转地址")?;
        let dest = gitee_redirect(&url, location)?;
        drop(response);
        response = get(dest).await.map_err(|_| "连接 Gitee 媒体分发服务失败")?;
    }
    if response.status().is_redirection() {
        return Err("Gitee 媒体重复跳转，请在原站查看".into());
    }
    if !response.status().is_success() {
        return Err(format!(
            "Gitee 媒体暂不可用（{}）",
            response.status().as_u16()
        ));
    }
    Ok(response)
}
fn mime(bytes: &[u8], hint: &str) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        Some("audio/wav")
    } else if bytes.get(4..8) == Some(b"ftyp") {
        Some(match bytes.get(8..12) {
            Some(b"avif" | b"avis") => "image/avif",
            Some(b"M4A ") => "audio/mp4",
            Some(b"qt  ") => "video/quicktime",
            _ => "video/mp4",
        })
    } else if bytes.starts_with(b"\x1a\x45\xdf\xa3") {
        Some(if hint.starts_with("audio/") {
            "audio/webm"
        } else {
            "video/webm"
        })
    } else if bytes.starts_with(b"ID3")
        || (bytes.len() > 2 && bytes[0] == 255 && bytes[1] & 224 == 224)
    {
        Some("audio/mpeg")
    } else if bytes.starts_with(b"OggS") {
        Some("audio/ogg")
    } else if bytes.starts_with(b"fLaC") {
        Some("audio/flac")
    } else {
        None
    }
}
fn payload(mut bytes: Vec<u8>, hint: &str) -> Result<Vec<u8>, String> {
    let kind = mime(&bytes, hint).ok_or("当前媒体格式无法预览，或文件使用了 Git LFS")?;
    // Binary IPC avoids base64 copies. The last byte gives the length of the MIME suffix.
    bytes.extend_from_slice(kind.as_bytes());
    bytes.push(kind.len() as u8);
    Ok(bytes)
}
#[tauri::command]
pub async fn preview_media(
    app: tauri::State<'_, App>,
    name: String,
    url: String,
) -> Result<tauri::ipc::Response, String> {
    let url = media_url(&name, &url)?;
    let _slot = app.media_slots.acquire().await.map_err(|_| "预览已取消")?;
    let response = fetch_media(&app, url).await?;
    let hint = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    const TOO_BIG: &str = "媒体超过 128 MB，无法在应用内预览";
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(TOO_BIG.into());
    }
    let bytes = crate::limited(response, MAX_BYTES).await.map_err(|e| {
        if e.starts_with("资料过大") {
            TOO_BIG.to_owned()
        } else {
            e
        }
    })?;
    Ok(tauri::ipc::Response::new(payload(bytes, &hint)?))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "anonymous GitHub public README image; no local credentials"]
    async fn public_image() {
        let app = App::new(crate::Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let url = media_url(
            "github/explore",
            "https://raw.githubusercontent.com/github/explore/main/topics/rust/rust.png",
        )
        .unwrap();
        let response = fetch_media(&app, url).await.unwrap();
        let bytes = crate::limited(response, MAX_BYTES).await.unwrap();
        assert_eq!(mime(&bytes, ""), Some("image/png"));
        println!("Anonymous public PNG: {} bytes", bytes.len());
    }
    #[tokio::test]
    #[ignore = "anonymous Gitee public image, signed raw redirect, no credentials"]
    async fn public_gitee_image() {
        let app = App::new(crate::Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let url=media_url("gitee:jeecg/JeecgBoot","https://gitee.com/jeecg/JeecgBoot/blob/main/jeecgboot-vue3/public/resource/img/logo.png").unwrap();
        let response = fetch_media(&app, url).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        assert!(matches!(
            response.url().host_str(),
            Some("raw.giteeusercontent.com" | "gitee.com")
        ));
        println!(
            "Anonymous Gitee image: HTTP {}, host {}",
            response.status().as_u16(),
            response.url().host_str().unwrap()
        );
        let bytes = crate::limited(response, MAX_BYTES).await.unwrap();
        assert_eq!(mime(&bytes, ""), Some("image/png"));
        println!("PNG validated: {} bytes", bytes.len());
    }
    #[test]
    fn only_accept_gitee_signed_same_file_once() {
        let origin = media_url(
            "gitee:demo/app",
            "https://gitee.com/demo/app/blob/main/docs/my%20logo.png",
        )
        .unwrap();
        let cdn = "https://raw.giteeusercontent.com/demo/app/raw/main/docs/my%20logo.png";
        let good = format!("{cdn}?signature=demo%2B1%3D%3D");
        let target = gitee_redirect(&origin, &good).unwrap();
        assert_eq!(target.as_str(), good);
        assert!(gitee_redirect(&target, &good).is_err());
        assert!(media_url("gitee:demo/app", &good).is_err());
        for invalid in [
            good.replace("https:", "http:"),
            good.replace(".com/", ".com.bad.invalid/"),
            good.replace(".com/", ".com:8443/"),
            good.replace("://", "://user@"),
            good.replace("/demo/", "/other/"),
            good.replace("logo.png", "file.png"),
            good.replace("signature=", "access_token="),
            format!("{cdn}?signature="),
            format!("{good}&next=bad"),
            format!("{good}#fragment"),
            "/login".into(),
            cdn.into(),
        ] {
            let error = gitee_redirect(&origin, &invalid).unwrap_err();
            assert!(!error.contains("signature"));
        }
    }
    #[test]
    fn accepts_large_gif_and_movie() {
        let mut gif = b"GIF89a".to_vec();
        gif.resize(9_936_198, 0);
        assert!(gif.len() < MAX_BYTES);
        assert!(payload(gif, "").unwrap().ends_with(b"image/gif\x09"));
        assert_eq!(mime(b"\0\0\0\x20ftypisom", ""), Some("video/mp4"));
        assert!(mime(b"<html>", "video/mp4").is_none());
    }
    #[test]
    fn gitee_media_keep_scope_and_encoding() {
        let name = "gitee:Owner_1/Demo";
        for route in ["raw", "blob"] {
            let src = format!("https://gitee.com/Owner_1/Demo/{route}/feature/foo/img/a%20B.png");
            assert_eq!(
                media_url(name, &src).unwrap().as_str(),
                "https://gitee.com/Owner_1/Demo/raw/feature/foo/img/a%20B.png"
            );
        }
        for url in [
            "https://gitee.com/Owner_1/other/raw/main/a.png",
            "https://gitee.com/Owner_1/Demo/raw/main/../../bad",
            "https://gitee.com/Owner_1/Demo/blob/main/a.svg",
            "https://gitee.com/Owner_1/Demo/raw/main/a.png?token=1",
            "https://gitee.com/Owner_1/Demo/raw/main%2Ffile",
            "https://github.com/user-attachments/assets/1",
            "https://gitee.com/Owner_1/Demo/releases/asset/x.png",
        ] {
            assert!(media_url(name, url).is_err(), "{url}");
        }
        assert!(media_url("a/b", "https://gitee.com/a/b/raw/main/a.png").is_err());
    }
    #[test]
    fn preview_hosts() {
        assert!(media_url(
            "a/b",
            "https://raw.githubusercontent.com/a/b/main/image.gif"
        )
        .is_ok());
        assert!(media_url(
            "a/b",
            "https://raw.githubusercontent.com/c/d/main/image.gif"
        )
        .is_err());
        assert!(media_url("a/b", "https://github.com/user-attachments/assets/123").is_ok());
        assert!(media_url("a/b", "https://example.invalid/cat.mp4").is_err());
    }
}
