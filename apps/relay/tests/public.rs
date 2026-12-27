use futures_util::{SinkExt, StreamExt};
use inf_codes_relay::Relay;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::{net::TcpListener, time::timeout};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Error, Message, client::IntoClientRequest, http::StatusCode},
};

fn credential(own: u8, peer: u8) -> String {
    format!(
        "{}.{}",
        hex::encode([own; 32]),
        hex::encode(Sha256::digest([peer; 32]))
    )
}

#[tokio::test]
async fn only_reciprocal_public_credentials_connect_and_duplicate_sides_are_rejected() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let relay = Relay::public("[]").unwrap();
    let task = tokio::spawn(relay.serve(listener));
    check_pairs(&url).await;
    task.abort();
}

#[tokio::test]
#[ignore = "requires the CI Compose stack on loopback with synthetic credentials"]
async fn compose_accepts_new_public_pairs() {
    check_pairs("ws://127.0.0.1:8787/v1/state").await;
}

async fn check_pairs(url: &str) {
    let request = |token: String| {
        let mut req = url.into_client_request().unwrap();
        req.headers_mut()
            .insert("authorization", format!("Bearer {token}").parse().unwrap());
        req
    };
    let connect = |a, b| connect_async(request(credential(a, b)));

    timeout(Duration::from_secs(5), async {
        let (mut first, _) = connect(1, 2).await.unwrap();
        let (mut unrelated, _) = connect(3, 1).await.unwrap();
        let Err(Error::Http(duplicate)) = connect(1, 2).await else {
            panic!("duplicate seat accepted");
        };
        assert_eq!(duplicate.status(), StatusCode::CONFLICT);
        for invalid in [hex::encode([1; 32]), credential(1, 1), "bad.value".into()] {
            let Err(Error::Http(denied)) = connect_async(request(invalid)).await else {
                panic!("malformed token accepted");
            };
            assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        }
        let (mut second, _) = connect(2, 1).await.unwrap();
        for socket in [&mut first, &mut second] {
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Message::text("ready")
            );
        }
        let frame = Message::binary(vec![3; 60 * 1024]);
        first.send(frame.clone()).await.unwrap();
        assert_eq!(second.next().await.unwrap().unwrap(), frame);
        assert!(
            timeout(Duration::from_millis(100), unrelated.next())
                .await
                .is_err()
        );
        let Err(Error::Http(duplicate)) = connect(2, 1).await else {
            panic!("active connection replaced");
        };
        assert_eq!(duplicate.status(), StatusCode::CONFLICT);
        first.close(None).await.unwrap();
        assert!(!matches!(second.next().await, Some(Ok(Message::Binary(_)))));
        let (mut again, _) = connect(1, 2).await.unwrap();
        let (mut other, _) = connect(2, 1).await.unwrap();
        for socket in [&mut again, &mut other] {
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Message::text("ready")
            );
        }
    })
    .await
    .expect("public pairing did not finish");
}
