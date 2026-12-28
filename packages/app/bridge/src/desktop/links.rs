use imagesize::ImageType;
use std::{fs::File, io::Write, path::PathBuf};
use tauri::{
    Url, WebviewWindow,
    ipc::{InvokeBody, Request},
};
use tauri_plugin_dialog::DialogExt;

fn web_link(raw: &str) -> Result<Url, ()> {
    let (_, tail) = raw.split_once("://").ok_or(())?;
    let authority = tail.split(['/', '?', '#']).next().ok_or(())?;
    if authority.is_empty()
        || authority.contains('@')
        || raw.contains('\\')
        || raw.chars().any(char::is_control)
    {
        return Err(());
    }
    let url = Url::parse(raw).map_err(|_| ())?;
    if matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
    {
        Ok(url)
    } else {
        Err(())
    }
}

#[tauri::command]
pub(super) fn open_web_link(window: WebviewWindow, url: String) -> Result<(), ()> {
    if window.label() != "main" {
        return Err(());
    }
    open::that_detached(web_link(&url)?.as_str()).map_err(|_| ())
}

pub(super) fn image_extension(bytes: &[u8]) -> Result<&'static str, ()> {
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(());
    }
    let extension = match imagesize::image_type(bytes).map_err(|_| ())? {
        ImageType::Png if bytes.ends_with(b"IEND\xaeB\x60\x82") => "png",
        ImageType::Jpeg if bytes.ends_with(b"\xff\xd9") => "jpg",
        ImageType::Webp => "webp",
        _ => return Err(()),
    };
    let size = imagesize::blob_size(bytes).map_err(|_| ())?;
    if !(1..=4096).contains(&size.width) || !(1..=4096).contains(&size.height) {
        return Err(());
    }
    Ok(extension)
}

fn destination(mut path: PathBuf, extension: &str) -> Result<PathBuf, ()> {
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    let suffix = path.extension().and_then(|s| s.to_str()).ok_or(())?;
    if suffix.eq_ignore_ascii_case(extension)
        || (extension == "jpg" && suffix.eq_ignore_ascii_case("jpeg"))
    {
        Ok(path)
    } else {
        Err(())
    }
}

// This is a local, user-initiated export. No relay action, provider path,
// suggested file name or destination from JavaScript is accepted.
#[tauri::command]
pub(super) async fn save_chat_image(window: WebviewWindow, request: Request<'_>) -> Result<(), ()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(());
    };
    if window.label() != "main" {
        return Err(());
    }
    let extension = image_extension(bytes)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter(extension.to_ascii_uppercase(), &[extension])
            .set_file_name(format!("inf-codes.{extension}"))
            .blocking_save_file()
        else {
            return Ok(());
        };
        let path = destination(file.into_path().map_err(|_| ())?, extension)?;
        File::create_new(path)
            .and_then(|mut file| file.write_all(&bytes))
            .map_err(|_| ())
    })
    .await
    .map_err(|_| ())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_urls_without_credentials_can_leave_the_webview() {
        for raw in ["https://example.test/a?b=c#d", "http://example.test/"] {
            assert_eq!(web_link(raw).unwrap().as_str(), raw);
        }
        for raw in [
            "javascript:alert(1)",
            "data:text/html,test",
            "file:///test.png",
            "tauri://localhost",
            "https://a:b@example.test/",
            "https://@example.test/",
            "https:example.test",
            "https:///example.test",
            "https://example.test/\n",
            "//example.test/path",
        ] {
            assert!(web_link(raw).is_err());
        }
    }

    #[test]
    fn exports_only_bounded_original_rasters_with_matching_extensions() {
        let mut png = hex::decode("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082").unwrap();
        assert_eq!(image_extension(&png), Ok("png"));
        png[16] = 1;
        assert!(image_extension(&png).is_err());
        assert!(image_extension(b"<svg />").is_err());
        assert!(image_extension(&[0; 8]).is_err());
        assert_eq!(
            destination("picture".into(), "png").unwrap(),
            PathBuf::from("picture.png")
        );
        assert!(destination("picture.JPEG".into(), "jpg").is_ok());
        assert!(destination("picture.html".into(), "png").is_err());
    }
}
