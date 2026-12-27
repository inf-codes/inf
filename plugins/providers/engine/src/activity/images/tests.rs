use super::*;
use serde_json::json;

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

#[test]
fn generated_bytes_never_enter_serialized_events_or_logs() {
    let mut images = Images::default();
    let key = "a".repeat(64);
    let open = json!({"prompt":"Blue hills\nprivate details","path":"/tmp/path.png"});
    let event = images.update(&key, &open, None, false).unwrap();
    assert_eq!(
        json!(event)["image"],
        json!({"id":"image-1","status":"generating","prompt":"Blue hills"})
    );
    assert!(images.update(&key, &open, None, false).is_none());
    let start = json!({"revisedPrompt":"secret=hidden"});
    let second = images
        .update(&"b".repeat(64), &start, Some("queued"), false)
        .unwrap();
    assert_eq!(
        json!(second)["image"],
        json!({"id":"image-2","status":"queued"})
    );
    let close = json!({"result":format!("data:image/png;base64,{PNG}"),"fileId":"private"});
    let event = images
        .update(&key, &close, Some("completed"), true)
        .unwrap();
    let Event::Image { image } = &event else {
        panic!("missing image")
    };
    assert_eq!(image.bytes().unwrap(), STANDARD.decode(PNG).unwrap());
    assert_eq!(
        json!(image),
        json!({"id":"image-1","status":"completed","prompt":"Blue hills",
        "mimeType":"image/png","size":68,"width":1,"height":1})
    );
    assert!(!format!("{event:?}").contains("Blue hills"));
    assert!(images.update(&key, &close, None, true).is_none());
    assert!(images.update(&key, &open, None, false).is_none());
}

#[test]
fn rejects_remote_or_mislabeled_images_and_bounded_dimensions() {
    for input in [
        "file:///tmp/path.png",
        "https://example.net/image.jpg",
        "data:image/svg+xml;base64,PHN2Zy8+",
        "data:image/png;base64,PHN2Zy8+",
        &format!("data:image/jpeg;base64,{PNG}"),
        &"A".repeat(25 * 1024),
    ] {
        assert!(decode(input, MAX_IMAGE_BYTES).is_none());
    }
    let mut data = STANDARD.decode(PNG).unwrap();
    assert!(decode(PNG, data.len() - 1).is_none());
    assert!(decode(PNG, data.len()).is_some());
    data[16..20].copy_from_slice(&4097u32.to_be_bytes());
    assert!(decode(&STANDARD.encode(data), MAX_IMAGE_BYTES).is_none());
}

#[test]
fn reads_non_square_jpeg_and_webp_headers_and_checks_the_declared_format() {
    let jpeg = b"\xff\xd8\xff\xc0\0\x11\x08\0\x02\0\x03\x03\x01\x11\0\x02\x11\0\x03\x11\0\xff\xd9";
    let webp = b"RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\x02\0\0\x01\0\0";
    for (mime, bytes) in [
        ("image/jpeg", jpeg.as_slice()),
        ("image/webp", webp.as_slice()),
    ] {
        let body = STANDARD.encode(bytes);
        let raster = decode(&body, bytes.len()).unwrap();
        assert_eq!(
            (raster.mime_type, raster.width, raster.height),
            (mime, 3, 2)
        );
        assert!(decode(&format!("data:image/png;base64,{body}"), bytes.len()).is_none());
    }
}

#[test]
fn failures_cancel_and_limits_do_not_publish_pixels() {
    for (status, expected) in [
        ("interrupted", "cancelled"),
        ("declined", "cancelled"),
        ("failed", "failed"),
        ("completed", "unavailable"),
    ] {
        let mut images = Images {
            bytes: MAX_TURN_BYTES,
            ..Default::default()
        };
        let close =
            json!({"result":PNG,"savedPath":"/tmp/ignored","prompt":"Authorization: private"});
        let event = images.update("key", &close, Some(status), true).unwrap();
        assert_eq!(
            json!(event)["image"],
            json!({"id":"image-1","status":expected})
        );
    }
    let mut images = Images::default();
    for i in 0..MAX_IMAGES {
        assert!(
            images
                .update(&i.to_string(), &Value::Null, None, false)
                .is_some()
        );
    }
    assert!(images.update("extra", &Value::Null, None, false).is_none());
    let event = images
        .update(
            "1",
            &json!({"result":PNG,"failure":{"type":"usageLimitExceeded"}}),
            None,
            true,
        )
        .unwrap();
    assert_eq!(json!(event)["image"]["status"], "failed");
}
