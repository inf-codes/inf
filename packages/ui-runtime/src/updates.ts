import { version as appVersion } from "../../../package.json";
import { errorMessage, type PluginRequirement } from "./client";
import type { Client, PluginMetadata, Registry, View } from "./index";
import { type ActiveWorker, startIsolated } from "./isolated/host";
import { isolatedManifest, readIsolated } from "./isolated/policy";

export interface ViewManifest extends PluginMetadata {
  id: string;
  version: string;
  permissions: string[];
  minAppVersion?: string;
  defaultEnabled?: boolean;
  unified?: boolean;
  serverPermissions?: string[];
  requires: { uiApi: string; slots: string[] };
}
interface Release {
  manifest: ViewManifest;
  js: string;
  css: string;
  envelope: string;
  digest?: string;
}
interface Installation {
  manifest: ViewManifest;
  undo?: (persist?: boolean) => void;
  recoverEdit?: () => void;
  remote?: boolean;
}
type Edit = { id: string; js?: string; css?: string };
export type WatchPlugins = (receive: (edit: Edit) => void) => Promise<void>;
interface Row {
  official?: boolean;
  blocked?: PluginRequirement;
  id: string;
  isolated?: ViewManifest;
  unified?: boolean;
  serverPermissions?: string[];
  bundled: boolean;
  bundledVersion?: string;
  bundledPermissions?: string[];
  bundledServerPermissions?: string[];
  digest?: string;
  enabled: boolean;
  required: boolean;
  installed?: string;
  version?: string;
  permissions?: string[];
  rollback?: {
    version: string | null;
    permissions: string[];
    serverPermissions?: string[];
  } | null;
}
interface Listing extends ViewManifest {
  official?: boolean;
  blocked?: PluginRequirement;
  isolated?: boolean;
  required: boolean;
  enabled: boolean;
  installed?: boolean;
  bundled?: boolean;
  immutable?: boolean;
  candidate?: ViewManifest;
  restore?: () => void;
  rollback?: Row["rollback"];
}
function clientVersion(client: Client) {
  // Older hosts reject unknown request fields.
  return client.getSnapshot().state?.official
    ? { clientVersion: appVersion }
    : {};
}
function targetVersion(row: Row) {
  // The host may ship a newer bundled version than the client, while its
  // catalog already offers a further, not yet installed update.
  return (
    row.installed ??
    (row.bundled && (row.version || row.unified)
      ? row.bundledVersion
      : undefined)
  );
}
function needsRelease(row: Row, bundled?: ViewManifest) {
  const target = targetVersion(row);
  if (!target) return false;
  // A unified UI must match the server exactly, including after a rollback.
  return (
    !bundled ||
    (row.unified ? target !== bundled.version : newer(target, bundled.version))
  );
}
interface Profile {
  lifetime: AbortController;
  workers: Map<string, ActiveWorker>;
  prefix: string;
  peer: string | null;
  client: Client;
  revision?: number;
  rows: Map<string, Row>;
  releases: Map<string, Release>;
  failed: Set<string>;
  pending: Promise<void>;
}

function bytes(input: string) {
  return Uint8Array.from(atob(input), (ch) => ch.charCodeAt(0));
}
function flags(unified?: boolean) {
  // Only hosts that understand atomic server + UI releases accept this flag.
  return unified ? { unified: true } : {};
}

function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

// Only stable major.minor.patch releases of the same UI API are supported.
function newer(version: string, previous: string) {
  const parse = (s: string) => {
    if (!/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(s))
      throw Error("Invalid release version");
    return s.split(".").map(Number);
  };
  const old = parse(previous);
  for (const [i, value] of parse(version).entries()) {
    if (value !== old[i]) return value > old[i];
  }
  return false;
}

export async function verifyRelease(envelope: string, publisher: string) {
  if (
    !publisher ||
    typeof envelope !== "string" ||
    new TextEncoder().encode(envelope).length > 1024 * 1024
  )
    throw Error("No trusted publisher or oversized view");
  const { signature, payload } = JSON.parse(envelope);
  if (typeof signature !== "string" || typeof payload !== "string")
    throw Error("Malformed release");
  const key = await crypto.subtle.importKey(
    "spki",
    bytes(publisher),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      bytes(signature),
      new TextEncoder().encode(payload),
    ))
  )
    throw Error("Invalid publisher signature");
  const { manifest, js, css, serverDigest } = JSON.parse(payload);
  if (
    typeof js !== "string" ||
    typeof css !== "string" ||
    !js ||
    typeof manifest?.id !== "string" ||
    manifest.id.length > 96 ||
    !/^[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)+$/.test(manifest.id) ||
    typeof manifest.version !== "string" ||
    manifest?.requires?.uiApi !== "^1.0.0" ||
    !strings(manifest.requires.slots) ||
    !strings(manifest.permissions) ||
    (manifest.unified === true
      ? !strings(manifest.serverPermissions) ||
        typeof serverDigest !== "string" ||
        !/^[0-9a-f]{64}$/.test(serverDigest)
      : manifest.unified !== undefined ||
        manifest.serverPermissions !== undefined ||
        serverDigest !== undefined)
  )
    throw Error("Incompatible UI release");
  if (
    manifest.minAppVersion !== undefined &&
    newer(manifest.minAppVersion, appVersion)
  )
    throw Error(
      `This plugin requires Inf ${manifest.minAppVersion} or later. You have ${appVersion}.`,
    );
  newer(manifest.version, "0.0.0");
  return { manifest, js, css, envelope } as Release;
}

/** Only bundled code and publisher-signed releases enter the client window.
 * Folder plugins have an independent worker-only lifecycle. */
export class LocalViews {
  readonly #active = new Map<string, Installation>();
  readonly #bundled = new Map<string, ViewManifest>();
  readonly #candidates = new Map<string, Release>();
  readonly #edits = new Map<string, Edit>();
  readonly #listeners = new Set<() => void>();
  readonly #captures = new WeakMap<
    Node,
    (manifest: ViewManifest, setup: View) => void
  >();
  #profile?: Profile;
  #revision = 0;
  notice = "";

  constructor(
    private registry: Registry,
    private publisher: string,
    private read: () => Promise<string[]>,
  ) {
    registry.onRenderError = (id) => {
      if (this.#profile?.workers.has(id)) {
        this.#stopFailed(this.#profile, id);
        return;
      }
      const current = this.#active.get(id);
      if (current?.recoverEdit) {
        current.recoverEdit();
        this.#notify();
        return;
      }
      if (current?.undo) {
        this.notice = current.manifest.unified
          ? `Could not render ${id}. Check the installed version in Plugins.`
          : `Rolled back ${id} after a rendering error`;
        this.#profile?.failed.add(`${id}@${current.manifest.version}`);
        // A rendering problem on one device must not roll back the host
        // or silently mount an old UI against its newer server.
        if (current.manifest.unified && !this.registry.isRequired(id))
          this.registry.setEnabled(id, false);
        current.undo(true);
        this.#notify();
      }
    };
  }

  // Keep opt-in views out of the workbench until this computer's selection
  // arrives, including when switching away from a computer that enabled one.
  #initiallyEnabled(manifest: ViewManifest) {
    return (
      this.registry.isRequired(manifest.id) ||
      (!manifest.unified && manifest.defaultEnabled !== false)
    );
  }

  register = (manifest: ViewManifest, setup: View) => {
    // The local compiler emits the exact same registration as the static bundle.
    if (
      typeof document !== "undefined" &&
      document.currentScript &&
      this.#captures.has(document.currentScript)
    )
      return this.stage(manifest, setup);
    this.registry.register(manifest.id, setup);
    this.registry.setEnabled(manifest.id, this.#initiallyEnabled(manifest));
    this.#bundled.set(manifest.id, manifest);
    this.#active.set(manifest.id, { manifest });
  };

  stage = (manifest: ViewManifest, setup: View) => {
    const capture =
      document.currentScript && this.#captures.get(document.currentScript);
    if (!capture) throw Error("No release in progress");
    capture(manifest, setup);
  };

  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };

  snapshot = () => this.#revision;

  #notify() {
    this.#revision++;
    for (const notify of this.#listeners) notify();
  }

  connect(client: Client, watch?: WatchPlugins) {
    let stopped = false;
    let reconnect = false;
    let syncing: Profile | undefined;
    let queued = false;
    let retry = 1000;
    let timer: number | undefined;
    const wake = () => {
      if (!document.hidden) refresh(true);
    };
    const refresh = (force = false) => {
      const { state, selected, error } = client.getSnapshot();
      if (!state || error) {
        this.#profile?.lifetime.abort();
        reconnect = true;
        return;
      }
      const prefix = `inf.views.v1.${state.identity.nodeId}.`;
      const previous = this.#profile;
      const newComputer =
        !previous ||
        previous.client !== client ||
        previous.prefix !== prefix ||
        previous.peer !== selected;
      const changed = newComputer || previous.lifetime.signal.aborted;
      if (changed) {
        // A transient disconnect must cancel workers and pending requests,
        // but toggling bundled views off drops their open pages and drafts.
        const sameCatalog =
          !newComputer &&
          previous.revision !== undefined &&
          previous.revision === state.viewsRevision;
        previous?.lifetime.abort();
        retry = 1000;
        this.#profile = {
          lifetime: new AbortController(),
          workers: new Map(),
          client,
          prefix,
          peer: selected,
          pending: Promise.resolve(),
          rows: new Map(),
          releases: new Map(),
          failed: new Set(),
        };
        this.#candidates.clear();
        this.notice = "";
        for (const [id, active] of [...this.#active]) {
          const bundled = this.#bundled.get(id);
          if (
            sameCatalog &&
            previous.rows.has(id) &&
            active.manifest === bundled
          )
            continue;
          this.#reset(id);
          if (bundled)
            this.registry.setEnabled(id, this.#initiallyEnabled(bundled));
        }
        this.#notify();
      } else {
        if (!force && !reconnect && previous.revision === state.viewsRevision)
          return;
        if (syncing === previous) {
          queued = true;
          return;
        }
      }
      if (timer !== undefined) window.clearTimeout(timer);
      reconnect = false;
      queued = false;
      const current = this.#profile;
      syncing = current;
      let success = false;
      void this.#enqueue(async (profile) => {
        // Only views.list can confirm the revision of the cached rows.
        await this.#sync(profile, false, changed);
        success = !this.notice;
      })
        .catch(() => {
          // #enqueue records the failure. A reconnect or retry can recover
          // even when a quiet computer has no more events to deliver.
        })
        .finally(() => {
          if (stopped || this.#profile !== current) return;
          syncing = undefined;
          if (queued) return refresh(true);
          if (typeof window === "undefined") return;
          // Older hosts don't emit view.changed for a new bundled catalog.
          // Only reconcile their active selections, never install offers.
          if (!success || selected !== null)
            timer = window.setTimeout(wake, success ? 60_000 : retry);
          retry = success ? 1000 : Math.min(retry * 2, 60_000);
        });
    };
    refresh();
    const unsubscribe = client.subscribe(refresh);
    void watch?.((edit) => {
      if (stopped) return;
      if (edit.js !== undefined || edit.css !== undefined) {
        this.#edits.set(edit.id, { ...this.#edits.get(edit.id), ...edit });
        if (this.#profile?.peer === null)
          void this.#enqueue((profile) => this.#applyEdits(profile)).catch(
            console.error,
          );
      }
      if (client.getSnapshot().selected === null) void client.refresh(true);
    }).catch(console.error);
    if (typeof window !== "undefined") {
      window.addEventListener("focus", wake);
      window.addEventListener("pageshow", wake);
      document.addEventListener("visibilitychange", wake);
    }
    return () => {
      stopped = true;
      if (this.#profile?.client === client) this.#profile.lifetime.abort();
      unsubscribe();
      if (typeof window !== "undefined") {
        window.clearTimeout(timer);
        window.removeEventListener("focus", wake);
        window.removeEventListener("pageshow", wake);
        document.removeEventListener("visibilitychange", wake);
      }
    };
  }

  #assert(profile: Profile) {
    if (profile !== this.#profile || profile.lifetime.signal.aborted)
      throw Error("Computer changed");
  }

  // Serialise state changes within one profile. A slow previous node never
  // blocks the next one and late replies cannot register a view there.
  #enqueue(action: (profile: Profile) => Promise<void>) {
    const profile = this.#profile;
    if (!profile) return Promise.reject(Error("Choose a computer in Devices"));
    const pending = profile.pending.then(async () => {
      this.#assert(profile);
      try {
        await action(profile);
      } catch (reason) {
        if (profile === this.#profile) this.notice = errorMessage(reason);
        throw reason;
      } finally {
        if (profile === this.#profile) this.#notify();
      }
    });
    profile.pending = pending.catch(() => {});
    return pending;
  }

  list(): Listing[] {
    const profile = this.#profile;
    const ids = new Set([...this.#active.keys(), ...this.#candidates.keys()]);
    const result: Listing[] = [];
    for (const row of profile?.rows.values() ?? []) {
      if (row.blocked) {
        ids.delete(row.id);
        const running = !row.unified && this.#active.get(row.id)?.manifest;
        result.push({
          ...(running || {
            id: row.id,
            name: row.blocked.name,
            description: row.blocked.description,
            author: row.blocked.author,
            category: row.blocked.category,
            icon: row.blocked.icon,
            version: row.blocked.version,
            unified: row.unified,
            permissions: [],
            requires: { uiApi: "^1.0.0", slots: [] },
          }),
          blocked: row.blocked,
          official: row.official,
          installed: !!running,
          enabled: !!running && row.enabled,
          required: row.required,
          immutable: !running,
        });
        continue;
      }
      if (row.isolated) {
        ids.delete(row.id);
        result.push({
          ...row.isolated,
          isolated: true,
          installed: true,
          bundled: false,
          required: false,
          enabled: row.enabled,
          rollback: row.rollback,
        });
        continue;
      }
      if (row.installed || row.bundled) ids.add(row.id);
    }
    for (const id of ids) {
      const row = profile?.rows.get(id);
      const current = this.#active.get(id);
      const candidate = this.#candidates.get(id)?.manifest;
      const target = row && targetVersion(row);
      const delivered = profile?.releases.get(`${id}@${target}`)?.manifest;
      const manifest =
        ((!row?.enabled || row.unified) && delivered) ||
        current?.manifest ||
        delivered ||
        candidate;
      if (!manifest) continue;
      const required = this.registry.isRequired(id) || !!row?.required;
      result.push({
        ...manifest,
        installed: !!current || !!row?.installed || !!row?.bundled,
        official: row?.official,
        bundled: row?.bundled ?? this.#bundled.has(id),
        enabled: required || (row?.enabled ?? this.registry.enabled(id)),
        required,
        immutable: !row && (profile?.peer !== null || !!manifest.unified),
        restore:
          current?.undo && !current.remote
            ? () => current.undo?.(true)
            : undefined,
        rollback: row?.rollback,
        candidate,
      });
    }
    return result;
  }

  setEnabled(id: string, enabled: boolean) {
    return this.#enqueue(async (profile) => {
      const row = profile.rows.get(id);
      if (row?.blocked && (row.unified || !this.#active.has(id)))
        throw Error("Update Inf to use this plugin");
      if (!enabled && (row?.required || this.registry.isRequired(id)))
        throw Error("Required plugin");
      if (row) return this.#change(profile, "views.enable", { id, enabled });
      if (profile.peer !== null || this.#bundled.get(id)?.unified)
        throw Error("Plugin unavailable on this computer");
      const wasEnabled = this.registry.enabled(id);
      this.registry.setEnabled(id, enabled);
      try {
        localStorage.setItem(`${profile.prefix}${id}.enabled`, String(enabled));
      } catch (e) {
        this.registry.setEnabled(id, wasEnabled);
        throw e;
      }
    });
  }

  scan() {
    return this.#enqueue((profile) => this.#sync(profile, true));
  }

  update(id: string, version?: string) {
    return this.#enqueue(async (profile) => {
      const release = this.#candidates.get(id);
      if (!release || (version && release.manifest.version !== version))
        throw Error("Release changed. Check for updates again.");
      const row = profile.rows.get(id);
      if (release.digest) {
        if (
          row?.version !== release.manifest.version ||
          (row.digest && row.digest !== release.digest) ||
          !!row.unified !== !!release.manifest.unified
        )
          throw Error("Release changed. Check for updates again.");
        profile.failed.delete(`${id}@${release.manifest.version}`);
        await this.#change(profile, "views.install", {
          id,
          version: release.manifest.version,
          digest: release.digest,
          ...flags(release.manifest.unified),
        });
      } else {
        if (profile.peer !== null) throw Error("Not a local release");
        await this.#apply(profile, release, "local");
        this.#candidates.delete(id);
      }
    });
  }

  rollback(id: string, version: string | null) {
    return this.#enqueue(async (profile) => {
      const row = profile.rows.get(id);
      if (row?.rollback?.version !== version)
        throw Error("Rollback changed. Check for updates again.");
      await this.#change(profile, "views.rollback", {
        id,
        version,
        ...flags(row.unified),
      });
    });
  }

  async #change(
    profile: Profile,
    method: string,
    params: Record<string, unknown>,
  ) {
    const unified = profile.rows.get(String(params.id))?.unified;
    // The server half may have appeared, changed version or stopped. Refresh
    // the server snapshot before mounting its corresponding view.
    if (unified) await profile.client.call(method, params);
    else await profile.client.query(method, params);
    this.#assert(profile);
    await this.#sync(profile, true);
  }

  async #get(profile: Profile, id: string, version: string) {
    this.#assert(profile);
    const key = `${id}@${version}`;
    const row = profile.rows.get(id);
    const digest = row?.version === version ? row.digest : undefined;
    let release = profile.releases.get(key);
    if (!release) {
      const { envelope } = await profile.client.query<{ envelope: string }>(
        "views.get",
        {
          id,
          version,
          ...flags(row?.unified),
          ...clientVersion(profile.client),
        },
      );
      release = await verifyRelease(envelope, this.publisher);
    }
    if (!release.digest) {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(release.envelope),
      );
      release.digest = Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    }
    if (digest && release.digest !== digest) {
      profile.releases.delete(key);
      throw Error("View release changed. Check for updates again.");
    }
    this.#assert(profile);
    if (
      release.manifest.id !== id ||
      release.manifest.version !== version ||
      !!release.manifest.unified !== !!row?.unified
    )
      throw Error("View release identity mismatch");
    const latest = row?.version === version;
    if (row?.unified && (latest || row.bundledVersion === version)) {
      const serverPermissions = latest
        ? row.serverPermissions
        : row.bundledServerPermissions;
      const permissions = latest ? row.permissions : row.bundledPermissions;
      if (
        JSON.stringify(permissions) !==
          JSON.stringify(release.manifest.permissions) ||
        JSON.stringify(serverPermissions) !==
          JSON.stringify(release.manifest.serverPermissions)
      )
        throw Error("Plugin permissions mismatch");
    }
    profile.releases.set(key, release);
    return release;
  }

  async #sync(profile: Profile, scan: boolean, initial = false) {
    this.notice = "";
    const errors: string[] = [];
    const { client, peer } = profile;
    // Older desktop cores only expose the native catalog.
    if (
      peer !== null ||
      client.getSnapshot().state?.viewsRevision !== undefined
    ) {
      const { views, revision } = await client.query<{
        views: Row[];
        revision: number;
      }>("views.list", clientVersion(client));
      this.#assert(profile);
      profile.rows = new Map();
      for (const row of views) {
        if (row.blocked) this.#candidates.delete(row.id);
        if (row.isolated !== undefined) {
          try {
            if (
              !Number.isSafeInteger(revision) ||
              revision < 0 ||
              row.bundled ||
              row.required ||
              row.version ||
              row.installed ||
              this.#bundled.has(row.id) ||
              typeof row.enabled !== "boolean" ||
              !row.digest ||
              !/^[a-f0-9]{64}$/.test(row.digest)
            )
              throw Error("Conflicting isolated release");
            row.isolated = isolatedManifest(row.isolated, row.id);
            if (!!row.isolated.unified !== !!row.unified)
              throw Error("Plugin type mismatch");
          } catch (reason) {
            errors.push(errorMessage(reason));
            continue;
          }
        }
        profile.rows.set(row.id, row);
      }
      profile.revision = revision;
    }
    if (this.#edits.size) await this.#applyEdits(profile);
    for (const [id, worker] of profile.workers) {
      const row = profile.rows.get(id);
      if (!row?.isolated || !row.enabled || worker.digest !== row.digest) {
        worker.stop();
        profile.workers.delete(id);
      } else worker.confirm(profile.revision ?? 0);
    }
    if (scan) this.#candidates.clear();
    // Drop releases that no longer belong to the current catalog or selection.
    for (const [key, { manifest }] of profile.releases) {
      const row = profile.rows.get(manifest.id);
      if (
        !row ||
        (manifest.version !== row.version &&
          manifest.version !== targetVersion(row))
      ) {
        profile.releases.delete(key);
        this.#candidates.delete(manifest.id);
      }
    }
    for (const [id, active] of this.#active) {
      this.#assert(profile);
      const row = profile.rows.get(id);
      try {
        const target = row && targetVersion(row);
        const bundled = this.#bundled.get(id);
        if (row?.isolated) {
          this.#reset(id);
          continue;
        }
        if (row && !!row.unified !== !!active.manifest.unified)
          throw Error("The client and host disagree on the plugin type");
        if (
          active.remote &&
          !(row?.blocked && !row.unified) &&
          (!row || !needsRelease(row, bundled))
        )
          this.#reset(id);
        const current = this.#active.get(id);
        if (!current) continue;
        if (row || current.manifest.unified)
          this.registry.setEnabled(
            id,
            this.registry.isRequired(id) ||
              !!(
                row &&
                (row.enabled || row.required) &&
                (!row.unified || current.manifest.version === target)
              ),
          );
        if (initial && peer === null && bundled && !bundled.unified && !target)
          await this.#restoreLocal(profile, bundled);
      } catch (error) {
        this.#assert(profile);
        errors.push(`${id}: ${errorMessage(error)}`);
      }
    }
    const mismatches: string[] = [];
    for (const row of profile.rows.values()) {
      const { id } = row;
      if (row.blocked) continue;
      if (row.isolated && row.digest) {
        this.#candidates.delete(id);
        const { isolated, digest } = row;
        if (!row.enabled) profile.failed.delete(digest);
        else if (!profile.workers.has(id)) {
          try {
            await this.#syncIsolated(profile, isolated, digest);
          } catch (reason) {
            this.#assert(profile);
            errors.push(`${id}: ${errorMessage(reason)}`);
          }
        }
        continue;
      }
      const bundled = this.#bundled.get(id);
      const target = targetVersion(row);
      // A bundled version alone doesn't mean the host has a signed copy for
      // views.get. Wait for a catalog change instead of requesting a missing UI.
      if (
        row.unified &&
        bundled?.unified &&
        target &&
        target !== bundled.version &&
        !profile.releases.has(`${id}@${target}`) &&
        (!this.publisher || (!row.version && !row.installed))
      ) {
        if (row.enabled || row.required || this.registry.isRequired(id))
          mismatches.push(
            `${bundled.name || id} (UI ${bundled.version}, server ${target})`,
          );
        continue;
      }
      if (!this.publisher) continue;
      try {
        await this.#syncRelease(profile, row, scan);
      } catch (error) {
        this.#assert(profile);
        errors.push(`${id}: ${errorMessage(error)}`);
      }
    }
    if (mismatches.length)
      errors.push(
        `Plugin versions don't match: ${mismatches.join(", ")}. Update and restart Inf ${peer === null ? "on this computer" : "on both devices"}.`,
      );
    if (
      this.publisher &&
      scan &&
      peer === null &&
      !Array.from(profile.rows.values()).some((row) => row.version)
    )
      await this.#scanLocal(profile, errors);
    this.#assert(profile);
    this.notice = errors.join(" · ");
    if (scan && errors.length) throw Error(this.notice);
  }

  #stopFailed(profile: Profile, id: string) {
    const worker = profile.workers.get(id);
    if (!worker) return;
    worker.stop();
    profile.workers.delete(id);
    profile.failed.add(worker.digest);
    this.notice = `Stopped isolated plugin ${id}. Disable and enable it to retry.`;
    this.#notify();
  }

  async #syncIsolated(
    profile: Profile,
    manifest: ViewManifest,
    digest: string,
  ) {
    const { id, version, unified } = manifest;
    if (profile.failed.has(digest))
      throw Error("Isolated plugin stopped. Disable and enable it to retry.");
    const reply = await profile.client.query<{ isolated: unknown }>(
      "views.get",
      { id, version, isolated: digest, ...flags(unified) },
    );
    const source = await readIsolated(reply.isolated, manifest, digest);
    this.#assert(profile);
    try {
      const worker = await startIsolated({
        source,
        manifest,
        digest,
        revision: profile.revision ?? 0,
        registry: this.registry,
        client: profile.client,
        signal: profile.lifetime.signal,
        onFailure: () => this.#stopFailed(profile, id),
      });
      this.#assert(profile);
      profile.workers.set(id, worker);
    } catch (reason) {
      profile.failed.add(digest);
      throw reason;
    }
  }

  async #syncRelease(profile: Profile, row: Row, scan: boolean) {
    this.#assert(profile);
    const { id, version } = row;
    const bundled = this.#bundled.get(id);
    if (bundled && !!bundled.unified !== !!row.unified)
      throw Error("The client and host disagree on the plugin type");
    const target = targetVersion(row);
    if (target === this.#candidates.get(id)?.manifest.version)
      this.#candidates.delete(id);
    if (target && needsRelease(row, bundled)) {
      if (profile.failed.has(`${id}@${target}`))
        throw Error(`Failed to render ${id} ${target}`);
      const active = this.#active.get(id);
      if (!active?.remote || active.manifest.version !== target) {
        const release = await this.#get(profile, id, target);
        if (row.enabled || row.required || this.registry.isRequired(id)) {
          await this.#apply(profile, release, "remote");
          this.#assert(profile);
          this.registry.setEnabled(id, true);
        }
      }
    }
    if (
      !scan ||
      !version ||
      (target && !newer(version, target)) ||
      (bundled && !row.unified && !newer(version, bundled.version))
    )
      return;
    const release = await this.#get(profile, id, version);
    this.#assert(profile);
    if (
      JSON.stringify(row.permissions) !==
      JSON.stringify(release.manifest.permissions)
    )
      throw Error("View permissions mismatch");
    this.#candidates.set(id, release);
  }

  async #restoreLocal(profile: Profile, bundled: ViewManifest) {
    this.#assert(profile);
    const { id } = bundled;
    // Preserve legacy desktop installs only where the node has no selection.
    if (!profile.rows.has(id) && !this.registry.isRequired(id)) {
      const saved = localStorage.getItem(`${profile.prefix}${id}.enabled`);
      if (saved === "true" || saved === "false")
        this.registry.setEnabled(id, saved === "true");
    }
    if (!this.publisher) return;
    const saved = localStorage.getItem(profile.prefix + id);
    if (!saved) return;
    const release = await verifyRelease(saved, this.publisher);
    if (
      !release.manifest.unified &&
      release.manifest.id === id &&
      newer(release.manifest.version, bundled.version)
    )
      await this.#apply(profile, release, "saved");
  }

  async #scanLocal(profile: Profile, errors: string[]) {
    this.#assert(profile);
    for (const envelope of await this.read()) {
      try {
        const release = await verifyRelease(envelope, this.publisher);
        this.#assert(profile);
        const { id, version } = release.manifest;
        const installed = this.#active.get(id);
        if (release.manifest.unified || installed?.manifest.unified) continue;
        if (!installed) throw Error(`Unknown view ${id}`);
        const current =
          this.#candidates.get(id)?.manifest ?? installed.manifest;
        if (newer(version, current.version)) this.#candidates.set(id, release);
      } catch (error) {
        this.#assert(profile);
        errors.push(errorMessage(error));
      }
    }
  }

  #reset(id: string) {
    let current = this.#active.get(id);
    while (current?.undo) {
      current.undo();
      current = this.#active.get(id);
    }
  }

  // A local edit becomes the new in-memory bundle. Keep only one undo for
  // render failures, without creating an installed release or a storage key.
  async #applyEdits(profile: Profile) {
    if (profile.peer !== null) return;
    for (const [id, edit] of this.#edits) {
      const previous = this.#bundled.get(id);
      if (!previous || this.#active.get(id)?.manifest !== previous) continue;
      try {
        const next = edit.js ? await this.#load(edit.js, id) : undefined;
        this.#assert(profile);
        if (this.#edits.get(id) !== edit) continue;
        const oldStyle = document.querySelector(
          `[data-view="${CSS.escape(id)}"]`,
        );
        if (!oldStyle) throw Error("Missing bundled stylesheet");
        const style = document.createElement("style");
        style.dataset.view = id;
        if (next) {
          if (!!next.manifest.unified !== !!previous.unified)
            throw Error("Plugin type changed");
          const undo = this.registry.replace(id, next.setup, "development");
          this.#bundled.set(id, next.manifest);
          this.#active.set(id, {
            manifest: next.manifest,
            recoverEdit: () => {
              this.#bundled.set(id, previous);
              this.#active.set(id, { manifest: previous });
              style.replaceWith(oldStyle);
              undo();
            },
          });
        }
        if (edit.css !== undefined) {
          style.textContent = edit.css;
          oldStyle.replaceWith(style);
        }
      } catch (reason) {
        this.#assert(profile);
        console.error(`[plugins] Could not update ${id}`, reason);
      }
      if (this.#edits.get(id) === edit) this.#edits.delete(id);
    }
  }

  async #load(js: string, expected: ViewManifest | string) {
    let loaded: { manifest: ViewManifest; setup: View } | undefined;
    const script = document.createElement("script");
    this.#captures.set(script, (entry, view) => {
      if (
        loaded ||
        (typeof expected === "string"
          ? entry.id !== expected
          : JSON.stringify(entry) !== JSON.stringify(expected)) ||
        typeof view !== "function"
      )
        throw Error("View manifest mismatch");
      loaded = { manifest: entry, setup: view };
    });
    const url = URL.createObjectURL(
      new Blob([js], { type: "text/javascript" }),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        script.onload = () => resolve();
        script.onerror = () => reject(Error("Could not load view"));
        script.src = url;
        document.head.append(script);
      });
      if (!loaded) throw Error("View failed to register");
      return loaded;
    } finally {
      this.#captures.delete(script);
      script.remove();
      URL.revokeObjectURL(url);
    }
  }

  async #apply(
    profile: Profile,
    release: Release,
    source: "remote" | "local" | "saved",
  ) {
    this.#assert(profile);
    const { manifest, css, envelope } = release;
    const id = manifest.id;
    const previous = this.#active.get(id);
    if (
      (manifest.unified && source !== "remote") ||
      (previous && !!previous.manifest.unified !== !!manifest.unified)
    )
      throw Error("The server and interface must be installed together");
    if (
      source !== "remote" &&
      (!previous || !newer(manifest.version, previous.manifest.version))
    )
      throw Error("Stale release");
    const { setup } = await this.#load(release.js, manifest);
    this.#assert(profile);
    const key = profile.prefix + id;
    const saved = source === "local" ? (localStorage.getItem(key) ?? "") : "";
    const oldStyle =
      previous &&
      document.querySelector<HTMLStyleElement | HTMLLinkElement>(
        `[data-view="${CSS.escape(id)}"]`,
      );
    if (previous && !oldStyle) throw Error("Missing bundled stylesheet");
    const style = document.createElement("style");
    style.textContent = css;
    style.dataset.view = id;
    const undo = previous
      ? this.registry.replace(id, setup)
      : this.registry.register(id, setup);
    const restore = (persist = false) => {
      if (this.#active.get(id)?.undo !== restore) return;
      if (previous) this.#active.set(id, previous);
      else this.#active.delete(id);
      if (oldStyle) style.replaceWith(oldStyle);
      else style.remove();
      undo();
      if (persist && source !== "remote") localStorage.setItem(key, saved);
    };
    if (oldStyle) oldStyle.replaceWith(style);
    else document.head.append(style);
    this.#active.set(id, {
      manifest,
      undo: restore,
      remote: source === "remote",
    });
    if (source === "local") {
      try {
        localStorage.setItem(key, envelope);
      } catch (err) {
        restore();
        throw err;
      }
    }
  }
}
