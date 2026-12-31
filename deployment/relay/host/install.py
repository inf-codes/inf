"""Install the reviewed Relay host files. Run as root outside the Actions runner."""

import argparse
import fcntl
import grp
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import subprocess
import sys
import uuid

SOURCE = Path(__file__).resolve().parents[1]
BASE = Path("/opt/inf-codes/relay-v1")
UNITS = Path("/etc/systemd/system")
NGINX = Path("/etc/nginx")
SNIPPET = NGINX / "snippets/inf-relay-v1.conf"
ZONES = NGINX / "conf.d/inf-relay-v1-zones.conf"
SOCKET = "inf-relay-v1-deploy.socket"
ENDPOINT = Path("/run/inf-relay-v1-deploy.sock")
OLD_SOCKET = "inf-relay-deploy.socket"
REVIEWED = ("compose.yaml", "Dockerfile", "Dockerfile.dockerignore", "host/deploy.py", "host/probe.py")


def run(*args, **env):
    # Never inherit Git redirects, Compose, alternate Docker endpoints or runner tokens.
    return subprocess.check_output(
        args, stdin=subprocess.DEVNULL, text=True, timeout=45, cwd="/",
        env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root", "LC_ALL": "C", **env},
    ).strip()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def trusted(path):
    # Resolve sites-enabled links separately. All writes target ordinary, admin-owned paths.
    for item in (*reversed(path.parents), path):
        if not item.exists() and not item.is_symlink():
            continue
        st = item.lstat()
        require(st.st_uid == 0 and not st.st_mode & 0o022 and not item.is_symlink(),
                f"Unsafe owner, permissions or symlink at {item}")


# Keep exact source offsets. Ignore comments, quoted delimiters and escaped characters.
TOKEN = re.compile(r'''#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|(?:\\.|\${[^}]*}|[^\s#"'{};\\])+''')


def directives(text):
    """Return (words, children, start, end) for complete directives and blocks."""
    tokens = iter(TOKEN.finditer(text))

    def parse(nested):
        rows, args = [], []
        for match in tokens:
            word = match[0]
            if word.startswith("#"):
                continue
            if word == "}":
                require(nested and not args, "Unsupported nginx block boundary")
                return rows, match.end()
            if word in (";", "{"):
                require(args, "Unsupported nginx directive")
                children, end = parse(True) if word == "{" else ([], match.end())
                rows.append((args, children, start, end))
                args = []
            else:
                if not args:
                    start = match.start()
                args.append(word[1:-1] if word[0] in "'\"" else word)
        require(not nested and not args, "Incomplete nginx configuration")
        return rows, len(text)

    return parse(False)[0]


def tls_servers(text):
    for words, children, start, stop in directives(text):
        blocks = children if words == ["http"] else [(words, children, start, stop)]
        for header, body, _, end in blocks:
            if header != ["server"]:
                continue
            names = [name.lower() for row, *_ in body if row[0] == "server_name" for name in row[1:]]
            if "relay.inf.codes" not in names:
                continue
            listens = [row for row, *_ in body if row[0] == "listen"]
            if not any("ssl" in row and row[1].split(":")[-1] == "443" for row in listens):
                continue
            require(names == ["relay.inf.codes"], "Relay TLS vhost is shared with another hostname")
            require(all("ssl" in row and row[1].split(":")[-1] == "443" for row in listens),
                    "Mixed TLS and non-TLS listeners in relay server")
            yield body, end


def edit(text, server, retire):
    body, end = server
    includes = [row for row, *_ in body if row[0] == "include" and NGINX / row[1] == SNIPPET]
    require(len(includes) <= 1, "Duplicate v1 includes")
    if retire:
        require(includes, "Install and release /v1 before retiring the legacy relay")
        legacy = [(rows, a, b) for row, rows, a, b in body if row == ["location", "=", "/v1/state"]]
        if not legacy:
            require(not any("/v1/state" in row for row, *_ in body), "Unexpected legacy location")
            return text
        require(len(legacy) == 1, "Ambiguous legacy location")
        rows, a, b = legacy[0]
        require([row[1:] for row, *_ in rows if row[0] == "proxy_pass"] == [["http://127.0.0.1:8787"]],
                "Unexpected legacy upstream")
        return text[:a] + "# Legacy Relay retired." + "\n" + text[b:]
    require(not any(row[0] == "location" and row[-1] == "/v1" for row, *_ in body),
            "An unmanaged /v1 location already exists")
    if includes:
        return text
    pos = end - 1
    return text[:pos].rstrip() + f"\n    include {SNIPPET};\n" + text[pos:]


def active_files():
    # Keep nginx -T output in memory only. It can contain private configuration.
    dump = run("nginx", "-T")
    return {Path(p).resolve(strict=True)
            for p in re.findall(r"^# configuration file (/[^\n]+):$", dump, re.M)}


def vhost(paths, selected, retire):
    if selected:
        selected = selected.resolve(strict=True)
        require(selected in paths, "--vhost must be loaded by nginx")
    candidates = []
    for path in sorted(paths):
        if not path.is_relative_to(NGINX) or (selected and path != selected):
            continue
        data = path.read_bytes()
        if b"relay.inf.codes" not in data.lower():
            continue
        text = data.decode()
        for block in tls_servers(text):
            candidates.append((path, text, block))
    require(len(candidates) == 1, "Expected one active relay.inf.codes TLS server. Check --vhost.")
    path, text, block = candidates[0]
    trusted(path)
    return path, edit(text, block, retire).encode(), stat.S_IMODE(path.stat().st_mode)


def file_changes(files):
    changes = []
    for path, data, mode in files:
        trusted(path)
        if path.exists():
            st = path.stat()
            require(path.is_file() and st.st_nlink == 1, f"Unexpected target {path}")
            if data == path.read_bytes() and stat.S_IMODE(st.st_mode) == mode:
                continue
        print("Update" if path.exists() else "Create", path)
        changes.append((path, data, mode))
    return changes


def write_files(changes, validate):
    """Keep earlier and failed versions outside nginx globs, on the same filesystem."""
    records = []
    stamp = uuid.uuid4().hex
    try:
        for path, data, mode in changes:
            path.parent.mkdir(mode=0o755, exist_ok=True)
            backup = path.parent / f".inf-relay-{stamp}"
            backup.mkdir(mode=0o700, exist_ok=True)
            before = backup / path.name
            staged = backup / (path.name + ".new")
            with staged.open("xb") as file:
                file.write(data)
                if path.exists():
                    os.fchown(file.fileno(), 0, path.stat().st_gid)
                os.fchmod(file.fileno(), mode)
            if path.exists():
                print("Backup", before)
                path.rename(before)
            records.append((path, before))
            staged.rename(path)
        validate()
    except BaseException:
        for path, before in reversed(records):
            if path.exists():
                path.rename(before.with_suffix(before.suffix + ".failed"))
            if before.exists():
                before.rename(path)
        raise


def proxy(changes):
    def validate():
        run("nginx", "-t")
        require({SNIPPET, ZONES} <= active_files(), "nginx must include conf.d/*.conf at http scope")
        if changes:
            run("systemctl", "reload", "nginx")

    try:
        write_files(changes, validate)
    except BaseException:
        if changes:
            print("Restored prior nginx files", file=sys.stderr)
            run("nginx", "-t")
            run("systemctl", "reload", "nginx")
        raise


def relay_container(project, image):
    containers = run(
        "docker", "ps", "-a", "--no-trunc", "--filter", f"label=com.docker.compose.project={project}",
        "--filter", "label=com.docker.compose.service=relay", "--format", "{{.ID}} {{.Image}}",
    )
    if not containers:
        return None
    match = re.fullmatch(rf"([0-9a-f]{{64}}) {image}:[0-9a-f]{{40}}", containers)
    require(match, f"Unexpected or ambiguous {project} relay container")
    return match[1]


def retire_legacy(site, check):
    run("/usr/bin/python3", "-I", str(SOURCE / "host/probe.py"))
    old = relay_container("inf-codes", "inf-codes-relay")
    unit = run("systemctl", "show", "-p", "LoadState", "--value", OLD_SOCKET)
    require(unit in ("loaded", "not-found"), "Check legacy socket unit")
    require(not running("inf-relay-deploy"), "Legacy deployment in progress")
    changes = file_changes([site])
    if unit == "loaded":
        print("Disable", OLD_SOCKET)
    if old:
        print("Stop legacy relay container", old)
    if check:
        return
    proxy(changes)
    run("/usr/bin/python3", "-I", str(SOURCE / "host/probe.py"))
    if unit == "loaded":
        run("systemctl", "disable", "--now", OLD_SOCKET)
    if old:
        run("docker", "stop", old)


def running(name):
    return run("systemctl", "list-units", "--no-legend", "--plain",
               "--state=activating,active,deactivating", f"{name}@*.service")


def check_version(tool, output, minimum):
    match = re.match(r"v?(\d+)\.(\d+)\.(\d+)", output)
    require(match and tuple(map(int, match.groups())) >= minimum,
            f"Check {tool} version (need {'.'.join(map(str, minimum))} or later)")


def install(site, check):
    runner = pwd.getpwnam("inf-runner")
    group = grp.getgrnam("inf-runner")
    memberships = {grp.getgrgid(gid).gr_name for gid in os.getgrouplist(runner.pw_name, runner.pw_gid)}
    require("inf-runner" in memberships and not memberships & {"root", "sudo", "docker", "wheel"}
            and runner.pw_uid != 0, "Check the unprivileged inf-runner account and group")
    require(not running("inf-relay-v1-deploy"), "Relay deployment in progress")
    require(not ENDPOINT.is_symlink() and (not ENDPOINT.exists() or ENDPOINT.is_socket()),
            f"Unexpected file at {ENDPOINT}")
    run("git", "--version")
    check_version("Docker", run("docker", "version", "--format", "{{.Server.Version}}"), (25, 0, 0))
    check_version("Compose", run("docker", "compose", "version", "--short"), (2, 20, 2))
    run("docker", "compose", "--env-file", "/dev/null", "-f", str(SOURCE / "compose.yaml"),
        "config", "--quiet", RELAY_TAG="0" * 40)
    if not relay_container("inf-relay-v1", "inf-relay-v1"):
        with socket.socket() as test:
            test.bind(("127.0.0.1", 7766))
    repo = BASE / "source.git"
    trusted(repo)
    trusted(BASE / "host")
    if repo.exists():
        require(run("git", f"--git-dir={repo}", "rev-parse", "--is-bare-repository") == "true",
                "Existing Relay source must be a bare repository")
    else:
        print("Initialize bare Git repository", repo)

    def source(name):
        path = SOURCE / name
        require(path.resolve(strict=True) == path and path.is_file(), f"Unexpected source {path}")
        return path.read_bytes()

    host = file_changes([
        *((BASE / name, source(name), 0o600) for name in REVIEWED),
        *((UNITS / name, source(f"host/{name}"), 0o644)
          for name in (SOCKET, "inf-relay-v1-deploy@.service")),
    ])
    nginx = file_changes([
        (ZONES, source("nginx/relay-v1-zones.conf"), 0o644),
        (SNIPPET, source("nginx/relay-v1.conf"), 0o644),
        site,
    ])
    print("Ensure active socket", ENDPOINT)
    if check:
        return
    BASE.mkdir(parents=True, mode=0o700, exist_ok=True)
    (BASE / "host").mkdir(mode=0o700, exist_ok=True)
    if not repo.exists():
        run("git", "init", "--bare", "--template=", str(repo))
    proxy(nginx)
    write_files(host, lambda: run("systemctl", "daemon-reload"))
    run("systemctl", "enable", SOCKET)
    refresh = not ENDPOINT.is_socket() or any(path == UNITS / SOCKET for path, *_ in host)
    run("systemctl", "restart" if refresh else "start", SOCKET)
    run("systemctl", "is-active", "--quiet", SOCKET)
    st = ENDPOINT.lstat()
    require(stat.S_ISSOCK(st.st_mode) and st.st_uid == 0 and st.st_gid == group.gr_gid
            and stat.S_IMODE(st.st_mode) == 0o660, f"Check socket ownership and mode at {ENDPOINT}")
    print("Ready for Actions → Relay → Run workflow → main")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Preflight and print planned changes only")
    parser.add_argument("--vhost", type=Path, help="Active relay.inf.codes TLS vhost file")
    parser.add_argument("--retire-legacy", action="store_true", help="Retire the old relay after a healthy v1 release")
    args = parser.parse_args()
    require(sys.platform == "linux" and os.geteuid() == 0 and sys.version_info >= (3, 11),
            "Run as root with Python 3.11+ on the Linux production host")
    os.umask(0o077)
    lock = os.open("/run", os.O_RDONLY | os.O_DIRECTORY)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    for unit in ("nginx", "docker"):
        run("systemctl", "is-active", "--quiet", unit)
    site = vhost(active_files(), args.vhost, args.retire_legacy)
    action = retire_legacy if args.retire_legacy else install
    action(site, args.check)
    if args.check:
        print("Preflight passed. No changes applied.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Relay host setup failed: {error}")
