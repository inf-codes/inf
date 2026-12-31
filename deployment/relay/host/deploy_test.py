"""Offline tests. No production service, Git fetch or Docker daemon."""

import socket
import subprocess
import unittest
from unittest.mock import call, patch

import deploy
import probe

SHA = "a" * 40
PREVIOUS = "b" * 40


class Release(unittest.TestCase):
    def test_exact_request(self):
        def decode(payload):
            tx, rx = socket.socketpair()
            with tx, rx:
                tx.sendall(payload)
                tx.shutdown(socket.SHUT_WR)
                return deploy.request(rx)

        packet = SHA.encode() + b"\n"
        self.assertEqual(decode(packet), SHA)
        for invalid in [b"main\n", packet + b"[]\n", packet[:-1], packet.upper(), b"x" * 41]:
            with self.assertRaises(ValueError):
                decode(invalid)

    @patch("deploy.git")
    def test_pinned_main_only(self, git):
        deploy.check_main(SHA)
        self.assertEqual(git.call_args_list[0], call(
            "fetch", "--quiet", "--no-tags",
            "https://github.com/inf-codes/inf.git", "refs/heads/main",
        ))
        self.assertEqual(git.call_args_list[1], call("merge-base", "--is-ancestor", SHA, "FETCH_HEAD"))
        args = git.call_args_list[2].args
        self.assertEqual(args[:5], ("diff", "--quiet", SHA, "FETCH_HEAD", "--"))
        for path in ["apps/relay", "packages/transport", "Cargo.lock", "deployment/relay"]:
            self.assertIn(path, args)

    @patch("deploy.run")
    @patch("deploy.git", return_value=b"changed")
    @patch("deploy.Path.read_bytes", return_value=b"reviewed")
    def test_host_drift_blocks_build(self, _read, _git, run):
        with self.assertRaisesRegex(RuntimeError, "reviewed compose.yaml"):
            deploy.build(SHA)
        run.assert_not_called()

    @patch("deploy.run")
    @patch("deploy.Path.read_bytes", return_value=b"reviewed")
    def test_release_uses_only_the_host_archive_and_the_v1_service(self, _read, run):
        def fake(*args, **kwargs):
            if args[0] == "git":
                return b"archive" if args[2] == "archive" else b"reviewed"
            if "ps" in args:
                return b""

        run.side_effect = fake
        deploy.deploy(SHA)
        calls = run.call_args_list
        build = next(item for item in calls if item.args[:2] == ("docker", "build"))
        self.assertEqual(build.kwargs["data"], b"archive")
        self.assertEqual(build.args[-2:], (f"inf-relay-v1:{SHA}", "-"))
        self.assertEqual(calls[-2].args[-5:], ("--no-build", "--wait", "--wait-timeout", "45", "relay"))
        self.assertEqual(calls[-1].args[-2:], ("-I", "host/probe.py"))

    @patch("deploy.activate")
    @patch("deploy.build")
    @patch("deploy.check_main", side_effect=[None, subprocess.CalledProcessError(1, "git diff")])
    def test_recheck_main_after_slow_build(self, _check, build, activate):
        with self.assertRaises(subprocess.CalledProcessError):
            deploy.deploy(SHA)
        build.assert_called_once_with(SHA)
        activate.assert_not_called()

    @patch("deploy.run")
    @patch("deploy.build")
    @patch("deploy.check_main")
    def test_activation_and_rollback_are_scoped_to_v1(self, _check, _build, run):
        for previous in [None, PREVIOUS]:
            with self.subTest(previous=previous), patch("deploy.current", return_value=previous):
                run.reset_mock()
                run.side_effect = [None, RuntimeError("TLS failed"), None, None]
                with self.assertRaisesRegex(RuntimeError, "TLS failed"):
                    deploy.deploy(SHA)
                launch, check, recovery, *tail = run.call_args_list
                self.assertEqual(launch.kwargs["RELAY_TAG"], SHA)
                self.assertEqual(launch.args[:4], ("docker", "compose", "--project-name", "inf-relay-v1"))
                self.assertIn("--wait", launch.args)
                self.assertEqual(check.args[-1], "host/probe.py")
                if previous:
                    self.assertEqual(recovery.args, launch.args)
                    self.assertEqual(recovery.kwargs["RELAY_TAG"], previous)
                    self.assertEqual(tail, [check])
                else:
                    self.assertEqual(recovery.args[-2:], ("stop", "relay"))
                    self.assertEqual(tail, [])


class Health(unittest.TestCase):
    @patch("probe.secrets.token_bytes", return_value=b"the sample nonce")
    def test_upgrade_requires_v1_challenge(self, _nonce):
        def exchange(reply):
            server, client = socket.socketpair()
            with server, client:
                server.sendall(reply)
                server.shutdown(socket.SHUT_WR)
                probe.handshake(client)
                self.assertTrue(server.recv(1024).startswith(b"GET /v1 HTTP/1.1\r\n"))

        headers = (
            b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
            b"Connection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"
        )
        challenge = b"\x82\x20" + bytes(32)
        exchange(headers + challenge)
        for invalid in [
            headers.replace(b"101", b"401"),
            headers.replace(b"s3pPL", b"wrong"),
            headers + challenge[:-1],
            headers + b"\x81\x20" + bytes(32),
        ]:
            with self.assertRaises(RuntimeError):
                exchange(invalid)


if __name__ == "__main__":
    unittest.main()
