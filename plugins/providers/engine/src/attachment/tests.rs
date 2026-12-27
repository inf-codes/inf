use super::*;

fn file(mime: &str, data: &[u8]) -> Attachment {
    Attachment {
        name: "отчёт".into(),
        mime_type: mime.into(),
        data: data.to_vec(),
    }
}

#[test]
fn rejects_paths_identifiers_and_malformed_text() {
    let mut document = file("text/plain", "текст".as_bytes());
    for name in [
        "",
        "  ",
        ".",
        " .. ",
        "folder/file",
        "a\\b",
        "A:x",
        "text\nfile",
        "\u{0085}",
        &"я".repeat(128),
    ] {
        document.name = name.to_owned();
        assert!(
            validate_attachments(std::slice::from_ref(&document)).is_err(),
            "{name:?}"
        );
    }
    document.name = "a".repeat(255);
    validate_attachments(&[document]).unwrap();
    for bytes in [b"abc\0def".as_slice(), b"\xff\xff", b"\xf0\x9f"] {
        assert!(validate_attachments(&[file("text/plain", bytes)]).is_err());
    }
    assert!(validate_attachments(&[file("application/octet-stream", b"hello")]).is_err());
}

#[test]
fn counts_bytes_across_files_before_base64() {
    let item = file("text/plain", b"x");
    validate_attachments(&vec![item.clone(); MAX_ATTACHMENTS]).unwrap();
    assert!(validate_attachments(&vec![item.clone(); MAX_ATTACHMENTS + 1]).is_err());
    let mut files = [file("text/plain", b""), item];
    files[0].data.resize(MAX_ATTACHMENT_BYTES - 1, b'x');
    validate_attachments(&files).unwrap();
    files[0].data.push(b'x');
    assert!(validate_attachments(&files).is_err());
}

#[test]
fn checks_declared_raster_formats_and_headers() {
    let png=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
    let jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF\0\x01\x01\0\0\x01\0\x01\0\0\xff\xd9";
    let webp = b"RIFF\x12\0\0\0WEBPVP8L\x05\0\0\0\x2f\0\0\0\0\0";
    for (mime, bytes) in [
        ("image/png", png.as_slice()),
        ("image/jpeg", jpeg.as_slice()),
        ("image/webp", webp.as_slice()),
    ] {
        let raster = file(mime, bytes);
        validate_attachments(std::slice::from_ref(&raster)).unwrap();
        assert!(validate_attachments(&[file(mime, &bytes[..bytes.len() - 1])]).is_err());
        assert!(validate_attachments(&[file(mime, b"<svg></svg>")]).is_err());
        assert!(validate_attachments(&[file("image/svg+xml", bytes)]).is_err());
        let mut corrupt = raster;
        corrupt.data[0] = 0;
        assert!(validate_attachments(&[corrupt]).is_err());
    }
    assert!(validate_attachments(&[file("image/webp", &png)]).is_err());
    assert!(validate_attachments(&[file("image/png", jpeg)]).is_err());
    assert!(validate_attachments(&[file("image/jpeg", webp)]).is_err());
}
