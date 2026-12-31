import type { Client, PluginMetadata, Registry, View } from "./index";

export interface ViewManifest extends PluginMetadata {
  id: string;
  version: string;
  permissions: string[];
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
  remote?: boolean;
}
interface Row {
  id: string;
  bundled: boolean;
  bundledVersion?: string;
  digest?: string;
  enabled: boolean;
  required: boolean;
  installed?: string;
  version?: string;
  permissions?: string[];
  rollback?: { version: string | null; permissions: string[] } | null;
}
interface Listing extends ViewManifest {
  required: boolean;
  enabled: boolean;
  installed?: boolean;
  bundled?: boolean;
  immutable?: boolean;
  candidate?: ViewManifest;
  restore?: () => void;
  rollback?: Row["rollback"];
}
function targetVersion(row: Row) {
  // The host may ship a newer bundled version than the client, while its
  // catalog already offers a further, not yet installed update.
  return (
    row.installed ??
    (row.bundled && row.version ? row.bundledVersion : undefined)
  );
}
interface Profile {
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
  const { manifest, js, css } = JSON.parse(payload);
  if (
    typeof js !== "string" ||
    typeof css !== "string" ||
    !js ||
    typeof manifest?.id !== "string" ||
    manifest.id.length > 96 ||
    !/^[a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)*$/.test(manifest.id) ||
    typeof manifest.version !== "string" ||
    manifest?.requires?.uiApi !== "^1.0.0" ||
    !Array.isArray(manifest.requires.slots) ||
    !manifest.requires.slots.every((s: unknown) => typeof s === "string") ||
    !Array.isArray(manifest.permissions) ||
    !manifest.permissions.every((p: unknown) => typeof p === "string")
  )
    throw Error("Incompatible UI release");
  newer(manifest.version, "0.0.0");
  return { manifest, js, css, envelope } as Release;
}

/** A server selects releases. Only the public key built into this client authorizes code. */
export class LocalViews {
  readonly #active = new Map<string, Installation>();
  readonly #bundled = new Map<string, ViewManifest>();
  readonly #candidates = new Map<string, Release>();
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
      const current = this.#active.get(id);
      if (current?.undo) {
        this.notice = `Rolled back ${id} after a rendering error`;
        this.#profile?.failed.add(`${id}@${current.manifest.version}`);
        current.undo(true);
        this.#notify();
      }
    };
  }

  register = (manifest: ViewManifest, setup: View) => {
    this.registry.register(manifest.id, setup);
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

  connect(client: Client) {
    const refresh = () => {
      const { state, selected, error } = client.getSnapshot();
      if (!state || error) return;
      const prefix = `inf.views.v1.${state.identity.nodeId}.`;
      const previous = this.#profile;
      const changed =
        !previous || previous.prefix !== prefix || previous.peer !== selected;
      if (changed) {
        this.#profile = {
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
        for (const id of [...this.#active.keys()]) {
          this.#reset(id);
          if (this.#active.has(id)) this.registry.setEnabled(id, true);
        }
        this.#notify();
      } else if (previous.revision === state.viewsRevision) return;
      void this.#enqueue(async (profile) => {
        profile.revision = state.viewsRevision;
        await this.#sync(profile, false, changed);
      }).catch(() => {
        // Retry on the next snapshot, even if the server revision didn't change.
        if (this.#profile?.prefix === prefix) this.#profile.revision = -1;
      });
    };
    refresh();
    return client.subscribe(refresh);
  }

  #assert(profile: Profile) {
    if (profile !== this.#profile) throw Error("Computer changed");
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
        if (profile === this.#profile) this.notice = String(reason);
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
      if (row.installed || row.bundled) ids.add(row.id);
    }
    for (const id of ids) {
      const row = profile?.rows.get(id);
      const current = this.#active.get(id);
      const candidate = this.#candidates.get(id)?.manifest;
      const target = row && targetVersion(row);
      const delivered = profile?.releases.get(`${id}@${target}`)?.manifest;
      const manifest =
        (!row?.enabled && delivered) ||
        current?.manifest ||
        delivered ||
        candidate;
      if (!manifest) continue;
      const required = this.registry.isRequired(id) || !!row?.required;
      result.push({
        ...manifest,
        installed: !!current || !!row?.installed || !!row?.bundled,
        bundled: row?.bundled ?? this.#bundled.has(id),
        enabled: required || (row?.enabled ?? this.registry.enabled(id)),
        required,
        immutable: !row && profile?.peer !== null,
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
      if (!enabled && (row?.required || this.registry.isRequired(id)))
        throw Error("Required plugin");
      if (row) return this.#change(profile, "views.enable", { id, enabled });
      if (profile.peer !== null)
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
          (row.digest && row.digest !== release.digest)
        )
          throw Error("Release changed. Check for updates again.");
        await this.#change(profile, "views.install", {
          id,
          version: release.manifest.version,
          digest: release.digest,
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
      if (profile.rows.get(id)?.rollback?.version !== version)
        throw Error("Rollback changed. Check for updates again.");
      await this.#change(profile, "views.rollback", { id, version });
    });
  }

  async #change(
    profile: Profile,
    method: string,
    params: Record<string, unknown>,
  ) {
    await profile.client.query(method, params);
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
        { id, version },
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
    if (release.manifest.id !== id || release.manifest.version !== version)
      throw Error("View release identity mismatch");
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
      }>("views.list", {});
      this.#assert(profile);
      profile.rows = new Map(views.map((row) => [row.id, row]));
      profile.revision = revision;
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
        if (
          active.remote &&
          (!target || (bundled && !newer(target, bundled.version)))
        )
          this.#reset(id);
        if (!this.#active.has(id)) continue;
        if (row)
          this.registry.setEnabled(
            id,
            row.enabled || row.required || this.registry.isRequired(id),
          );
        if (initial && peer === null && bundled && !target)
          await this.#restoreLocal(profile, bundled);
      } catch (error) {
        this.#assert(profile);
        errors.push(`${id}: ${String(error)}`);
      }
    }
    if (this.publisher) {
      for (const row of profile.rows.values()) {
        try {
          await this.#syncRelease(profile, row, scan);
        } catch (error) {
          this.#assert(profile);
          errors.push(`${row.id}: ${String(error)}`);
        }
      }
      if (
        scan &&
        peer === null &&
        !Array.from(profile.rows.values()).some((row) => row.version)
      )
        await this.#scanLocal(profile, errors);
    }
    this.#assert(profile);
    this.notice = errors.join(", ");
    if (scan && errors.length) throw Error(this.notice);
  }

  async #syncRelease(profile: Profile, row: Row, scan: boolean) {
    this.#assert(profile);
    const { id, version } = row;
    const bundled = this.#bundled.get(id);
    const target = targetVersion(row);
    if (target === this.#candidates.get(id)?.manifest.version)
      this.#candidates.delete(id);
    if (target && (!bundled || newer(target, bundled.version))) {
      if (profile.failed.has(`${id}@${target}`))
        throw Error(`Failed to render ${id} ${target}`);
      const active = this.#active.get(id);
      if (!active?.remote || active.manifest.version !== target) {
        const release = await this.#get(profile, id, target);
        if (row.enabled || row.required || this.registry.isRequired(id))
          await this.#apply(profile, release, "remote");
      }
    }
    if (
      !scan ||
      !version ||
      (target && !newer(version, target)) ||
      (bundled && !newer(version, bundled.version))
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
    if (
      !profile.rows.has(id) &&
      !this.registry.isRequired(id) &&
      localStorage.getItem(`${profile.prefix}${id}.enabled`) === "false"
    )
      this.registry.setEnabled(id, false);
    if (!this.publisher) return;
    const saved = localStorage.getItem(profile.prefix + id);
    if (!saved) return;
    const release = await verifyRelease(saved, this.publisher);
    if (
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
        if (!installed) throw Error(`Unknown view ${id}`);
        const current =
          this.#candidates.get(id)?.manifest ?? installed.manifest;
        if (newer(version, current.version)) this.#candidates.set(id, release);
      } catch (error) {
        this.#assert(profile);
        errors.push(String(error));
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

  async #load({ manifest, js }: Release): Promise<View> {
    let setup: View | undefined;
    const script = document.createElement("script");
    this.#captures.set(script, (entry, view) => {
      if (
        setup ||
        JSON.stringify(entry) !== JSON.stringify(manifest) ||
        typeof view !== "function"
      )
        throw Error("View manifest mismatch");
      setup = view;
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
      if (!setup) throw Error("View failed to register");
      return setup;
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
      source !== "remote" &&
      (!previous || !newer(manifest.version, previous.manifest.version))
    )
      throw Error("Stale release");
    const setup = await this.#load(release);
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
