"""Root-owned systemd socket handler. The runner sends exactly one commit ID."""

import os
from pathlib import Path
import re
import socket
import subprocess
import sys

REPOSITORY = "https://github.com/inf-codes/inf.git"
PROJECT = "inf-relay-v1"
REVIEWED = ("compose.yaml", "Dockerfile", "Dockerfile.dockerignore", "host/deploy.py", "host/probe.py")
INPUTS = (
    "Cargo.toml", "Cargo.lock", "apps/relay", "packages/transport",
    "apps/core/Cargo.toml", "apps/desktop/src-tauri/Cargo.toml",
    "packages/plugin-host/Cargo.toml",
    "deployment/relay/Dockerfile", "deployment/relay/Dockerfile.dockerignore",
)


def request(stream):
    # A short read is possible even for a single send. Require EOF after LF.
    stream.settimeout(10)
    with stream.makefile("rb") as reader:
        data = reader.read(42)
    if not re.fullmatch(rb"[0-9a-f]{40}\n", data):
        raise ValueError("Expected one main revision")
    return data[:-1].decode("ascii")


def run(*command, capture=False, data=None, timeout=30, **env):
    return subprocess.run(
        command, check=True, timeout=timeout, env={**os.environ, **env},
        input=data, stdin=subprocess.DEVNULL if data is None else None,
        stdout=subprocess.PIPE if capture else sys.stderr,
    ).stdout


def git(*args):
    return run("git", "--git-dir=source.git", *args, capture=True, timeout=45)


def check_main(revision):
    git("fetch", "--quiet", "--no-tags", REPOSITORY, "refs/heads/main")
    git("merge-base", "--is-ancestor", revision, "FETCH_HEAD")
    # An unrelated main commit must not strand a verified release.
    git(
        "diff", "--quiet", revision, "FETCH_HEAD", "--", *INPUTS,
        "deployment/relay", ":(exclude,glob)**/*.md",
    )


def build(revision):
    for path in REVIEWED:
        if git("show", f"{revision}:deployment/relay/{path}") != Path(path).read_bytes():
            raise RuntimeError(f"Install the reviewed {path} on the host first")
    # Never consume files, Docker flags, credentials or build caches from the runner.
    archive = git("archive", revision, "--", *INPUTS)
    run(
        "docker", "build", "--file", "deployment/relay/Dockerfile",
        "--label", f"org.opencontainers.image.revision={revision}",
        "--tag", f"{PROJECT}:{revision}", "-", data=archive, timeout=540,
    )


def compose(tag, *args, capture=False):
    return run(
        "docker", "compose", "--project-name", PROJECT, "--file", "compose.yaml",
        "--env-file", "/dev/null", *args, "relay",
        RELAY_TAG=tag, capture=capture, timeout=70,
    )


def current(revision):
    container = compose(revision, "ps", "--quiet", capture=True).strip()
    if not container:
        return None
    if not re.fullmatch(rb"[0-9a-f]{12,64}", container):
        raise RuntimeError("Ambiguous v1 container")
    image = run(
        "docker", "inspect", "--format", "{{.Config.Image}}", container.decode(), capture=True
    ).decode().strip()
    match = re.fullmatch(rf"{PROJECT}:([0-9a-f]{{40}})", image)
    if not match:
        raise RuntimeError("Unexpected v1 image")
    return match[1]


def activate(revision):
    compose(revision, "up", "--detach", "--no-build", "--wait", "--wait-timeout", "45")
    run(sys.executable, "-I", "host/probe.py", timeout=12)


def deploy(revision):
    check_main(revision)
    build(revision)
    check_main(revision)
    previous = current(revision)
    try:
        activate(revision)
    except Exception:
        if previous and previous != revision:
            print(f"Restoring previous v1 release {previous}", file=sys.stderr)
            activate(previous)
        elif not previous:
            # First install only. Keep the failed container for inspection.
            compose(revision, "stop")
        raise


if __name__ == "__main__":
    with socket.socket(fileno=0) as client:
        sha = request(client)
        deploy(sha)
        client.sendall(f"ready {sha}\n".encode())
