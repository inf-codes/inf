"""Verify the WebSocket upgrade and inf-relay v1 binary challenge."""

import argparse
import base64
import hashlib
import http.client
import secrets
import socket
import ssl

HOST = "relay.inf.codes"
GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def handshake(stream):
    key = base64.b64encode(secrets.token_bytes(16))
    expected = base64.b64encode(hashlib.sha1(key + GUID).digest()).decode()
    stream.sendall(
        b"GET /v1 HTTP/1.1\r\nHost: " + HOST.encode() + b"\r\n"
        b"Upgrade: websocket\r\nConnection: Upgrade\r\n"
        b"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + key + b"\r\n\r\n"
    )
    with stream.makefile("rb") as reader:
        status = reader.readline(256).split()
        if status[:2] != [b"HTTP/1.1", b"101"]:
            raise RuntimeError("Relay rejected the WebSocket upgrade")
        headers = http.client.parse_headers(reader)
        if (
            headers.get("Upgrade", "").lower() != "websocket"
            or "upgrade" not in {
                token.strip() for token in headers.get("Connection", "").lower().split(",")
            }
            or headers.get("Sec-WebSocket-Accept") != expected
        ):
            raise RuntimeError("Invalid WebSocket upgrade")
        # FIN + binary opcode, unmasked 32-byte payload. Close before enrollment.
        if reader.read(2) != b"\x82\x20" or len(reader.read(32)) != 32:
            raise RuntimeError("Missing inf-relay challenge")


def probe(loopback):
    # Even the TLS check connects to the local nginx, with real SNI and trust.
    with socket.create_connection(("127.0.0.1", 7766 if loopback else 443), 5) as raw:
        if loopback:
            handshake(raw)
        else:
            context = ssl.create_default_context()
            with context.wrap_socket(raw, server_hostname=HOST) as stream:
                handshake(stream)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--loopback", action="store_true", help="Check plain WS before nginx")
    probe(parser.parse_args().loopback)
    print("WebSocket upgrade and v1 challenge OK")
