import json
import os
import unittest
from copy import deepcopy
from unittest.mock import patch

from service_inputs import classify, deployed_relay, relay_inputs


CORE = "apps/core/Cargo.toml"
DESKTOP = "apps/desktop/src-tauri/Cargo.toml"
HOST = "packages/plugin-host/Cargo.toml"


def crate(name, *edges, version="1.0.0"):
    entry = {"name": name, "version": version, "dependencies": list(edges)}
    if not name.startswith("inf-"):
        entry["source"] = "registry+https://example.invalid"
    return entry


class ServiceInputs(unittest.TestCase):
    def setUp(self):
        packages = [
            crate("inf-relay", "inf-transport"),
            crate("inf-transport", "transport", "codec"),
            crate("codec", "shared 2.0.0"),
            crate("shared"), crate("shared", version="2.0.0"), crate("transport"),
            crate("inf-core"), crate("inf-desktop", "open"),
            crate("inf-plugin-host", "rustix", "tempfile", "dunce"),
            crate("open"), crate("rustix", version="1.0.1"), crate("tempfile"),
            crate("winapi-util"), crate("dunce"),
        ]
        members = [p.removesuffix("/Cargo.toml") for p in (CORE, DESKTOP, HOST)]
        self.base = {
            "Cargo.toml": {"workspace": {"members": members}},
            "Cargo.lock": {"version": 4, "package": packages},
            CORE: {"package": crate("inf-core")},
            DESKTOP: {"package": crate("inf-desktop"), "dependencies": {"open": "1.0.0"}},
            HOST: {"package": crate("inf-plugin-host")},
        }
        self.head = deepcopy(self.base)
        self.edges = {p["name"]: p["dependencies"] for p in self.head["Cargo.lock"]["package"]}

    def check(self, *paths, relay=False, workflow=False, status="M"):
        changes = {path: status for path in paths}
        for event in ("pull_request", "push"):
            with self.subTest(event=event, changes=changes):
                result = relay_inputs(event, changes, self.base.__getitem__, self.head.__getitem__)
                self.assertEqual(result, {
                    "relay": relay,
                    "workflow": workflow and event == "pull_request",
                })

    def test_shared_cache_action_verifies_containers_without_deploying(self):
        self.check(".github/actions/rust-cache/action.yml", workflow=True)

    def test_core_and_website_dependencies_do_not_ship_with_relay(self):
        self.head[CORE]["dev-dependencies"] = {"tempfile": "1.0.0"}
        self.head[CORE]["target"] = {"cfg(unix)": {"dependencies": {
            "rustix": {"version": "1.0.0", "features": ["fs"]},
        }}}
        self.edges["inf-core"].extend(["tempfile", "rustix"])
        paths = (CORE, "Cargo.lock", "apps/core/src/lib.rs",
                 "apps/core/tests/wire.rs")
        self.check(*paths)
        self.check(*paths, "packages/ui/src/beui/components/agents/prompt-editor.tsx")
        self.check(*paths, "apps/docs/content/docs/chats.en.mdx")
        self.check(*paths, "packages/transport/src/link.rs", relay=True)
        self.check(*paths, "packages/transport/src/wire.rs", relay=True)
        self.check(*paths, ".cargo/config.toml", relay=True)
        self.check(*paths, "deployment/relay/Dockerfile", relay=True)

    def test_storage_changes_only_add_app_edges(self):
        self.head[DESKTOP]["dependencies"]["open"] = {"version": "1.0.0", "features": ["shell"]}
        self.head[HOST]["target"] = {"cfg(windows)": {"dependencies": {"winapi-util": "1.0.0"}}}
        self.edges["inf-plugin-host"].append("winapi-util")
        self.edges["open"].append("dunce")
        self.check("Cargo.lock", DESKTOP, HOST)
        self.check("Cargo.lock", DESKTOP, HOST, "apps/docs/content/docs/settings.mdx")

    def test_transitive_transport_changes_still_build(self):
        for name in ("shared", "transport"):
            self.edges[name].append("tempfile")
            self.check("Cargo.lock", relay=True)
            self.edges[name].clear()
        self.edges["inf-transport"].append("inf-core")
        self.check("Cargo.lock", CORE, relay=True)

    def test_ambiguous_or_incomplete_inputs_still_build(self):
        for edge in ("missing", "shared"):
            self.edges["inf-core"].append(edge)
            self.check("Cargo.lock", relay=True)
            self.edges["inf-core"].clear()
        for status in ("A", "D", "T"):
            self.check(CORE, status=status, relay=True)
            self.check("Cargo.lock", status=status, relay=True)
        self.head[CORE]["package"]["build"] = "build.rs"
        self.check(CORE, relay=True)
        self.head["Cargo.lock"]["version"] = 999
        self.check("Cargo.lock", relay=True)

    def test_git_history_and_added_cargo_members(self):
        diff = b"M\0Cargo.lock\0D\0apps/core/Cargo.toml\0A\0apps/replacement/Cargo.toml\0"
        for event in ("pull_request", "push"):
            for base in ("0" * 40, "f" * 40):
                self.assertEqual(classify(event, base, "HEAD"), {
                    "relay": True, "workflow": False,
                })
            with patch("service_inputs.git", return_value=diff) as git:
                self.assertTrue(classify(event, "HEAD", "HEAD")["relay"])
                git.assert_called_once_with(
                    "diff", "--no-renames", "--name-status", "-z", "HEAD", "HEAD", "--"
                )

    @patch("service_inputs.deployed_relay")
    @patch("service_inputs.changed_files")
    @patch("service_inputs.read")
    @patch("service_inputs.subprocess.run")
    def test_push_cannot_strand_an_earlier_relay_change(self, run, read, diff, deployed):
        # A changes relay. B touches app dependencies and can cause the host
        # to reject A before the deploy job has even started.
        # A shallow CI checkout need not contain the simulated HEAD^.
        run.return_value.returncode = 0
        self.edges["inf-core"].append("tempfile")
        read.side_effect = lambda rev, path: (self.head if rev == "B" else self.base)[path]
        app = {"Cargo.lock": "M"}
        diff.return_value = app
        self.assertFalse(classify("pull_request", "HEAD", "B")["relay"])
        deployed.assert_not_called()
        deployed.return_value = None
        self.assertTrue(classify("push", "HEAD", "B")["relay"])
        deployed.return_value = "HEAD"
        self.assertFalse(classify("push", "HEAD", "B")["relay"])
        deployed.return_value = "HEAD^"
        self.assertFalse(classify("push", "HEAD", "B")["relay"])
        diff.side_effect = [app, app | {"apps/relay/src/main.rs": "M"}]
        self.assertTrue(classify("push", "HEAD", "B")["relay"])

    @patch.dict(os.environ, GITHUB_REPOSITORY="example/repo")
    @patch("service_inputs.subprocess.check_output")
    def test_only_confirmed_deployments_are_usable(self, api):
        sha = "a" * 40
        deployment = json.dumps([{
            "id": 1, "ref": "main", "sha": sha, "environment": "relay-production",
            "performed_via_github_app": {"slug": "github-actions"},
        }])
        for state in ("queued", "in_progress", "failure", "success"):
            api.side_effect = [deployment, json.dumps([{"state": state}])]
            self.assertEqual(deployed_relay(), sha if state == "success" else None)
        api.side_effect = ["[]", OSError()]
        self.assertIsNone(deployed_relay())
        self.assertIsNone(deployed_relay())

    def test_direct_inputs_and_workflow_only_changes(self):
        for path in (
            "apps/web/app/page.tsx", "apps/docs/content/guide.md", "packages/ui/src/components/button.tsx",
            "packages/ui/src/styles/themes.css", "packages/tsconfig/base.json", "package.json",
            "bun.lock", "deployment/sites/Dockerfile.dockerignore", "deployment/sites/compose.yaml",
        ):
            self.check(path)
        for path in (
            "Cargo.toml", "apps/relay/src/main.rs", "packages/transport/src/lib.rs",
            "deployment/relay/compose.yaml", "deployment/relay/Dockerfile.dockerignore",
        ):
            self.check(path, relay=True)
        self.check("deployment/sites/README.md", "deployment/relay/README.md")
        self.check(".github/workflows/relay.yml", relay=True, workflow=True)
        self.check(".github/service_inputs.py", workflow=True)
        self.check(".github/relay-workflow.test.ts", workflow=True)
        self.check(".github/release-policy.ts", workflow=True)
        self.check(".github/workflows/sites.yml", ".github/sites-workflow.test.ts")
        self.check("packages/transport/README.md", "apps/relay/README.md")


if __name__ == "__main__":
    unittest.main()
