import type { Registry, View } from "./index";

export interface ViewManifest {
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
}
interface Installation {
  manifest: ViewManifest;
  restore?: () => void;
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
  if (!publisher || envelope.length > 1024 * 1024)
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
    manifest?.requires?.uiApi !== "^1.0.0" ||
    !Array.isArray(manifest.permissions) ||
    !manifest.permissions.every((p: unknown) => typeof p === "string")
  )
    throw Error("Incompatible UI release");
  return { manifest, js, css, envelope } as Release;
}

/** Locally signed, trusted views only. No path, URL or JS source comes from an RPC argument. */
export class LocalViews {
  readonly #active = new Map<string, Installation>();
  readonly #candidates = new Map<string, Release>();
  #capture?: (manifest: ViewManifest, setup: View) => void;
  #busy = false;
  #prefix = "";
  notice = "";

  constructor(
    private registry: Registry,
    private publisher: string,
    private read: () => Promise<string[]>,
  ) {
    registry.onRenderError = (id) => {
      const current = this.#active.get(id);
      if (current?.restore) {
        this.notice = `Rolled back ${id} after a rendering error`;
        current.restore();
      }
    };
  }

  register = (manifest: ViewManifest, setup: View) => {
    this.registry.register(manifest.id, setup);
    this.#active.set(manifest.id, { manifest });
  };

  stage = (manifest: ViewManifest, setup: View) => {
    if (!this.#capture) throw Error("No release in progress");
    this.#capture(manifest, setup);
  };

  list() {
    return Array.from(this.#active, ([id, active]) => ({
      ...active.manifest,
      enabled: this.registry.enabled(id),
      required: this.registry.isRequired(id),
      restore: active.restore,
      candidate: this.#candidates.get(id)?.manifest,
    }));
  }

  setEnabled(id: string, enabled: boolean) {
    if (!this.#prefix || this.#busy) throw Error("View registry unavailable");
    this.registry.setEnabled(id, enabled);
    try {
      localStorage.setItem(this.#prefix + id + ".enabled", String(enabled));
    } catch (e) {
      this.registry.setEnabled(id, !enabled);
      throw e;
    }
  }

  async scan(additional: string[] = []) {
    if (this.#busy) throw Error("Update in progress");
    this.#candidates.clear();
    if (!this.publisher) return;
    const errors: string[] = [];
    for (const envelope of [...(await this.read()), ...additional]) {
      try {
        const release = await verifyRelease(envelope, this.publisher);
        const { id, version } = release.manifest;
        const installed = this.#active.get(id);
        if (!installed) throw Error(`Unknown view ${id}`);
        const current =
          this.#candidates.get(id)?.manifest ?? installed.manifest;
        if (newer(version, current.version)) this.#candidates.set(id, release);
      } catch (error) {
        errors.push(String(error));
      }
    }
    if (errors.length) throw Error(errors.join(", "));
  }

  async restoreProfile(nodeId: string) {
    this.#prefix = `inf.views.v1.${nodeId}.`;
    for (const [id, current] of this.#active) {
      try {
        if (
          !this.registry.isRequired(id) &&
          localStorage.getItem(this.#prefix + id + ".enabled") === "false"
        )
          this.registry.setEnabled(id, false);
        if (!this.publisher) continue;
        const saved = localStorage.getItem(this.#prefix + id);
        if (!saved) continue;
        const release = await verifyRelease(saved, this.publisher);
        if (
          release.manifest.id === id &&
          newer(release.manifest.version, current.manifest.version)
        )
          await this.#apply(release, true);
      } catch (error) {
        this.notice = `Using bundled ${id}. ${String(error)}`;
      }
    }
  }

  async update(id: string) {
    const release = this.#candidates.get(id);
    if (!release || !this.#prefix || this.#busy)
      throw Error("No available release");
    this.#busy = true;
    try {
      await this.#apply(release, false);
      this.#candidates.delete(id);
    } finally {
      this.#busy = false;
    }
  }

  async #load({ manifest, js }: Release): Promise<View> {
    let setup: View | undefined;
    this.#capture = (entry, view) => {
      if (
        setup ||
        JSON.stringify(entry) !== JSON.stringify(manifest) ||
        typeof view !== "function"
      )
        throw Error("View manifest mismatch");
      setup = view;
    };
    const script = document.createElement("script");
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
      this.#capture = undefined;
      script.remove();
      URL.revokeObjectURL(url);
    }
  }

  async #apply(release: Release, restoring: boolean) {
    const { manifest, css, envelope } = release;
    const id = manifest.id;
    const previous = this.#active.get(id);
    if (!previous || !newer(manifest.version, previous.manifest.version))
      throw Error("Stale release");
    const setup = await this.#load(release);
    const key = this.#prefix + id;
    const saved = restoring ? "" : (localStorage.getItem(key) ?? "");
    const oldStyle = document.querySelector<HTMLStyleElement | HTMLLinkElement>(
      `[data-view="${CSS.escape(id)}"]`,
    );
    if (!oldStyle) throw Error("Missing bundled stylesheet");
    const style = document.createElement("style");
    style.textContent = css;
    style.dataset.view = id;
    const undo = this.registry.replace(id, setup);
    const restore = () => {
      if (this.#active.get(id)?.restore !== restore) return;
      this.#active.set(id, previous);
      style.replaceWith(oldStyle);
      undo();
      localStorage.setItem(key, saved);
    };
    oldStyle.replaceWith(style);
    this.#active.set(id, { manifest, restore });
    try {
      localStorage.setItem(key, envelope);
    } catch (err) {
      restore();
      throw err;
    }
  }
}
