"""Offline preflight, exact nginx edits and rollback, without any production services."""

import os
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch
import uuid

import deploy
import install

LEGACY = """
    location = /v1/state {
        if ($request_uri != "/v1/state") { return 404; }
        proxy_pass http://127.0.0.1:8787;
    }
"""
RELAY = """
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name relay.inf.codes;
    # A comment containing } and ; and the word server.
    add_header Example "{not a block}";
    location / { return 404; }
""" + LEGACY + "}"
OTHERS = """
server { listen 443 ssl default_server; ssl_reject_handshake on; }
server { listen 443 ssl; server_name inf.codes; location / { return 200; } }
server { listen 80; server_name relay.inf.codes; return 301 https://$host$request_uri; }
"""
INCLUDE = f"include {install.SNIPPET};"


def edited(text, retire=False):
    block, = install.tls_servers(text)
    return install.edit(text, block, retire)


class Host(unittest.TestCase):
    def test_only_exact_tls_vhost_changes_and_rerun_is_idempotent(self):
        for config in [OTHERS + RELAY + OTHERS, f"http {{ {OTHERS}{RELAY} }}", RELAY.replace(LEGACY, "")]:
            with self.subTest(config=config):
                result = edited(config)
                self.assertEqual(result.replace(f"    {INCLUDE}\n", ""), config)
                self.assertEqual(edited(result), result)
                retired = edited(result, retire=True)
                self.assertNotIn("/v1/state", retired)
                self.assertIn(INCLUDE, retired)
                self.assertEqual(edited(retired, retire=True), retired)

    def test_reject_ambiguous_names_listeners_and_conflicting_locations(self):
        self.assertEqual(list(install.tls_servers(OTHERS)), [])
        for config in [
            RELAY.replace("server_name ", "server_name inf.codes "),
            RELAY.replace("443 ssl;", "80;", 1),
            RELAY.replace(LEGACY, "location = /v1 { return 404; }"),
            RELAY.replace(LEGACY, INCLUDE * 2),
        ]:
            with self.assertRaises(RuntimeError):
                edited(config)
        with self.assertRaisesRegex(RuntimeError, "legacy upstream"):
            edited(edited(RELAY).replace(":8787", ":3000"), retire=True)

    @patch("install.trusted")
    @patch("install.Path.read_bytes", return_value=RELAY.encode())
    @patch("install.Path.resolve", lambda path, **_: path)
    def test_only_active_and_unambiguous_files(self, _read, _trust):
        paths = {install.NGINX / "a", install.NGINX / "b"}
        with self.assertRaisesRegex(RuntimeError, "Expected one"):
            install.vhost(paths, None, False)
        with self.assertRaisesRegex(RuntimeError, "loaded"):
            install.vhost(paths, install.NGINX / "c", False)
        with patch("install.Path.stat", return_value=SimpleNamespace(st_mode=0o644)):
            result = install.vhost(paths, install.NGINX / "b", False)
            self.assertEqual(result[0], install.NGINX / "b")
            self.assertIn(INCLUDE.encode(), result[1])

    @patch("install.run")
    @patch("install.trusted")
    @patch("install.grp.getgrnam", return_value=SimpleNamespace(gr_gid=123))
    @patch("install.grp.getgrgid", return_value=SimpleNamespace(gr_name="inf-runner"))
    @patch("install.pwd.getpwnam", return_value=SimpleNamespace(pw_name="inf-runner", pw_uid=123, pw_gid=123))
    @patch("install.os.getgrouplist", return_value=[123])
    @patch("install.socket.socket")
    @patch("install.write_files")
    def test_check_is_read_only(self, write_files, _socket, _groups, _pwd, _gid, _group, _trust, run):
        self.assertEqual(set(install.REVIEWED), set(deploy.REVIEWED))
        run.side_effect = lambda *args, **_: "25.0.0" if "version" in args else ""
        site = (install.NGINX / "example", edited(RELAY).encode(), 0o644)
        install.install(site, check=True)
        write_files.assert_not_called()
        for request in run.call_args_list:
            self.assertIn(request.args[:2], {
                ("systemctl", "list-units"), ("git", "--version"),
                ("docker", "compose"), ("docker", "ps"), ("docker", "version"),
            })
        with self.assertRaisesRegex(RuntimeError, "Compose version"):
            install.check_version("Compose", "v2.20.1", (2, 20, 2))

    @patch("install.run")
    @patch("install.os.fchown")
    @patch("install.trusted")
    @patch("install.grp.getgrnam", return_value=SimpleNamespace(gr_gid=123))
    @patch("install.grp.getgrgid", return_value=SimpleNamespace(gr_name="inf-runner"))
    @patch("install.pwd.getpwnam", return_value=SimpleNamespace(pw_name="inf-runner", pw_uid=123, pw_gid=123))
    @patch("install.os.getgrouplist", return_value=[123])
    @patch("install.socket.socket")
    @patch("install.ENDPOINT")
    def test_provision_and_repeat(self, endpoint, _sock, _groups, _pwd, _gid, _group, _trust, _owner, run):
        root = Path(os.environ.get("BB_THREAD_STORAGE", "/tmp")) / f"relay-test-{uuid.uuid4()}"
        base, units, nginx = root / "relay", root / "units", root / "nginx"
        snippet, zones = nginx / "snippets/relay.conf", nginx / "conf.d/zones.conf"
        vhost = nginx / "site"
        nginx.mkdir(mode=0o700, parents=True)
        vhost.write_text(RELAY)
        endpoint.is_symlink.return_value = endpoint.exists.return_value = False
        endpoint.is_socket.return_value = False
        endpoint.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFSOCK | 0o660, st_uid=0, st_gid=123)

        def fake(*args, **_):
            if args[:2] == ("git", "init"):
                Path(args[-1]).mkdir()
            if args[0] == "git" and "rev-parse" in args:
                return "true"
            if args[:2] == ("nginx", "-T"):
                return f"# configuration file {zones}:\n# configuration file {snippet}:"
            return "25.0.0" if "version" in args else ""

        run.side_effect = fake
        with patch.multiple(install, BASE=base, UNITS=units, NGINX=nginx, SNIPPET=snippet, ZONES=zones):
            install.install(install.vhost([vhost], None, False), False)
            for name in deploy.REVIEWED:
                self.assertEqual((base / name).read_bytes(), (install.SOURCE / name).read_bytes())
            for name in [install.SOCKET, "inf-relay-v1-deploy@.service"]:
                self.assertEqual((units / name).read_bytes(), (install.SOURCE / "host" / name).read_bytes())
            self.assertIn(call("systemctl", "enable", install.SOCKET), run.call_args_list)
            self.assertIn(call("systemctl", "restart", install.SOCKET), run.call_args_list)
            self.assertIn(call("systemctl", "reload", "nginx"), run.call_args_list)
            self.assertEqual(vhost.read_text().count(f"include {snippet};"), 1)
            self.assertIn(LEGACY, vhost.read_text())
            endpoint.is_socket.return_value = True
            run.reset_mock()
            with patch("install.write_files", wraps=install.write_files) as write:
                install.install(install.vhost([vhost], None, False), False)
                self.assertTrue(all(not request.args[0] for request in write.call_args_list))
            self.assertNotIn(call("systemctl", "restart", install.SOCKET), run.call_args_list)
            self.assertNotIn(call("systemctl", "reload", "nginx"), run.call_args_list)

    @patch("install.os.fchown")
    @patch("install.run")
    def test_failed_validation_restores_every_file_and_keeps_failed_versions(self, run, _owner):
        directory = Path(os.environ.get("BB_THREAD_STORAGE", "/tmp")) / f"relay-test-{uuid.uuid4()}"
        directory.mkdir(mode=0o700)
        vhost = directory / "relay"
        vhost.write_text(RELAY)
        vhost.chmod(0o640)
        snippet = directory / "new.conf"
        run.side_effect = [RuntimeError("config invalid"), "", ""]
        with self.assertRaisesRegex(RuntimeError, "config invalid"):
            install.proxy([(vhost, b"bad", 0o644), (snippet, b"bad snippet", 0o644)])
        self.assertEqual(vhost.read_text(), RELAY)
        self.assertEqual(stat.S_IMODE(vhost.stat().st_mode), 0o640)
        self.assertFalse(snippet.exists())
        self.assertEqual(len(list(directory.glob(".inf-relay-*/*.failed"))), 2)
        self.assertEqual(run.call_args_list, [
            call("nginx", "-t"), call("nginx", "-t"), call("systemctl", "reload", "nginx")
        ])

    @patch("install.file_changes", return_value=[])
    @patch("install.proxy")
    @patch("install.run")
    def test_retirement_requires_verified_v1_and_only_stops_exact_legacy_container(self, run, proxy, _files):
        old = "a" * 64
        container = f"{old} inf-codes-relay:{'b' * 40}"
        run.side_effect = RuntimeError("unhealthy")
        with self.assertRaisesRegex(RuntimeError, "unhealthy"):
            install.retire_legacy(None, False)
        proxy.assert_not_called()
        run.side_effect = ["", container, "loaded", "", "", "", ""]
        install.retire_legacy(None, False)
        calls = run.call_args_list
        self.assertIn("label=com.docker.compose.project=inf-codes", calls[-6].args)
        self.assertIn("label=com.docker.compose.service=relay", calls[-6].args)
        self.assertEqual(calls[-2:], [
            call("systemctl", "disable", "--now", "inf-relay-deploy.socket"),
            call("docker", "stop", old),
        ])
        for unexpected in [container + "\n" + container, container.replace("inf-codes-relay", "inf-codes-site")]:
            run.side_effect = ["", unexpected]
            with self.assertRaisesRegex(RuntimeError, "ambiguous"):
                install.retire_legacy(None, False)


if __name__ == "__main__":
    unittest.main()
