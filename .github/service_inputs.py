"""Classify automatic service runs from the two Git trees, without resolving crates."""

import json
import os
import re
import subprocess
import sys
import tomllib
from collections import defaultdict


def git(*args):
    return subprocess.check_output(["git", *args])


def read(revision, path):
    return tomllib.loads(git("show", f"{revision}:{path}").decode())


def graph(lock):
    # Cargo v4 shortens unambiguous edges to a name. Never pick the first
    # version or guess which source a qualified edge refers to.
    if set(lock) != {"version", "package"} or lock["version"] != 4:
        raise ValueError("unsupported lock format")
    packages = {}
    index = defaultdict(list)
    for package in lock["package"]:
        name = package["name"]
        key = (name, package["version"])
        packages[key] = package
        index[name].append(key)
        index[" ".join(key)].append(key)

    def resolve(edge):
        (key,) = index[edge]
        return key

    if len(packages) != len(lock["package"]):
        raise ValueError("duplicate package")
    edges = {}
    for key, package in packages.items():
        dependencies = package.get("dependencies", [])
        if not isinstance(dependencies, list):
            raise ValueError("invalid dependencies")
        edges[key] = [resolve(edge) for edge in dependencies]

    # Include the test suite as well as the production binary. The lock
    # deliberately overestimates this set across features and platforms.
    relay = resolve("inf-codes-relay")
    sync = resolve("inf-codes-sync")
    protocol = resolve("inf-codes-protocol")
    if any("source" in packages[key] for key in (relay, sync, protocol)):
        raise ValueError("expected local relay crates")
    pending = [relay, sync]
    reachable = set()
    while pending:
        key = pending.pop()
        if key not in reachable:
            reachable.add(key)
            pending.extend(edges[key])
    if protocol not in reachable:
        raise ValueError("missing protocol")
    return packages, reachable


def split_dependencies(manifest):
    # Cargo still parses every member in the Docker context. Keep package
    # metadata, targets, workspace settings and build instructions intact.
    metadata = {}
    dependencies = {}
    for target, source in [("", manifest), *manifest.get("target", {}).items()]:
        table = source.copy()
        if not target:
            table.pop("target", None)
        for section in ("dependencies", "dev-dependencies"):
            for name, spec in table.pop(section, {}).items():
                dependencies[target, section, name] = spec
        if table:
            metadata[target] = table
    return metadata, dependencies


def registry_edge(name, spec, parent, packages, used):
    if isinstance(spec, str):
        spec = {"version": spec}
    if set(spec) - {"version", "features", "optional", "default-features"}:
        return False
    # Do not resolve requirements. Accept only an unambiguous locked edge
    # at the requested version or a compatible patch in the same minor.
    if name not in packages[parent]["dependencies"]:
        return False
    (dep,) = (key for key in packages if key[0] == name)
    if dep in used or not packages[dep].get("source", "").startswith("registry+"):
        return False
    requested = spec["version"]
    locked = dep[1]
    if not all(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", v) for v in (requested, locked)):
        return False
    series, patch = requested.rsplit(".", 1)
    actual, revision = locked.rsplit(".", 1)
    return requested == locked or (
        series == actual and series != "0.0" and int(patch) < int(revision)
    )


def app_only(manifests, before, after):
    old, used = graph(before("Cargo.lock"))
    new, current = graph(after("Cargo.lock"))
    if old.keys() != new.keys() or used != current:
        return False
    for key in old:
        if old[key] == new[key]:
            continue
        # Only allow edge changes outside the closure, between existing crates.
        if key in used or (old[key] | {"dependencies": []}) != (
            new[key] | {"dependencies": []}
        ):
            return False

    members = after("Cargo.toml")["workspace"]["members"]
    for path in manifests:
        manifest = after(path)
        left, previous = split_dependencies(before(path))
        right, updated = split_dependencies(manifest)
        package = manifest["package"]
        key = (package["name"], package["version"])
        if (
            path.removesuffix("/Cargo.toml") not in members
            or left != right
            or key in used
            or "source" in new[key]
        ):
            return False
        for entry in previous.keys() | updated.keys():
            if previous.get(entry) == updated.get(entry):
                continue
            for specs, lock in ((previous, old), (updated, new)):
                if entry in specs and not registry_edge(
                    entry[-1], specs[entry], key, lock, used
                ):
                    return False
    return True


def cargo_inputs(changes):
    return {p for p in changes if p == "Cargo.lock" or p.endswith("/Cargo.toml")}


def needs_relay(changes, before, after):
    direct = ("apps/relay/", "packages/relay/protocol/", "deployment/relay/")
    if "Cargo.toml" in changes or any(
        path.startswith(direct) and not path.endswith(".md") for path in changes
    ):
        return True

    cargo = cargo_inputs(changes)
    if not cargo:
        return False
    for path, status in changes.items():
        # Quick checks delegates mixed Cargo + sync changes to this job.
        if (
            path.startswith(("packages/relay/sync/", ".cargo/"))
            or path == "packages/relay/production-url.txt"
        ):
            return True
        # The Dockerfile also needs the other members' target files to exist.
        if status != "M" and (
            path in cargo
            or path.endswith(("/src/lib.rs", "/src/main.rs", "/tests/wire.rs"))
        ):
            return True
    try:
        return not app_only(cargo - {"Cargo.lock"}, before, after)
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"Uncertain Cargo inputs ({type(error).__name__}), verifying relay", file=sys.stderr)
        return True


def services(event, changes, before, after):
    workflow = event == "pull_request" and any(
        p == ".github/workflows/relay.yml" or p.startswith(".github/actions/rust-cache/")
        for p in changes
    )
    # Docs imports globals.css, whose Tailwind @source scans all of ui/src.
    sites = any(
        path in ("package.json", "bun.lock")
        or path.startswith(("apps/web/", "apps/docs/", "packages/ui/", "packages/tsconfig/"))
        or path.startswith("deployment/sites/") and not path.endswith(".md")
        for path in changes
    )
    return {"relay": needs_relay(changes, before, after), "sites": sites, "workflow": workflow}


def changed_files(base, head):
    # Treat renames as a deletion and an addition.
    diff = git("diff", "--no-renames", "--name-status", "-z", base, head, "--")
    fields = diff.decode(errors="surrogateescape").split("\0")[:-1]
    return {path: status for status, path in zip(fields[::2], fields[1::2], strict=True)}


def deployed_relay():
    def latest(path):
        url = f"repos/{os.environ['GITHUB_REPOSITORY']}/deployments{path}"
        return json.loads(subprocess.check_output(["gh", "api", url], timeout=15))[0]

    try:
        deployment = latest("?environment=relay-production&per_page=1")
        if (
            deployment["ref"] == "main"
            and deployment["environment"] == "relay-production"
            and deployment["performed_via_github_app"]["slug"] == "github-actions"
            and re.fullmatch("[0-9a-f]{40}", deployment["sha"])
            and latest(f"/{deployment['id']}/statuses?per_page=1")["state"] == "success"
        ):
            return deployment["sha"]
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, IndexError):
        print("::warning::Could not confirm the last relay deployment", file=sys.stderr)
    return None


def classify(event, base, head):
    if not base or base == "0" * 40 or subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}"],
        stdout=subprocess.DEVNULL,
    ).returncode == 1:
        print("Missing base, verifying both services", file=sys.stderr)
        return {"relay": True, "sites": True, "workflow": False}
    # PRs compare the base with the tested merge commit. Pushes compare before/after.
    changes = changed_files(base, head)
    outputs = services(event, changes, lambda p: read(base, p), lambda p: read(head, p))
    if event == "push" and not outputs["relay"] and cargo_inputs(changes):
        # A newer Cargo.lock can make the host reject an earlier, real relay
        # release. Only skip if the deployed revision also covers that release.
        deployed = deployed_relay()
        if not deployed or subprocess.run(
            ["git", "merge-base", "--is-ancestor", deployed, base]
        ).returncode:
            outputs["relay"] = True
        elif deployed != base:
            outputs["relay"] = needs_relay(
                changed_files(deployed, head),
                lambda p: read(deployed, p),
                lambda p: read(head, p),
            )
    return outputs


if __name__ == "__main__":
    outputs = classify(os.environ["GITHUB_EVENT_NAME"], os.environ["BASE"], os.environ["GITHUB_SHA"])
    for key, value in outputs.items():
        print(f"{key}={str(value).lower()}")
