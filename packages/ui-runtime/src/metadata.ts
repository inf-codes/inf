// The per-session cache and refresh policy come from the original providers/catalog.ts.
// Only explicitly requested metadata reads are shared. Commands, chat data and secrets
// must never go through this cache.
const FRESH_MS = 30_000;
const RETAIN_MS = 10 * 60_000;
const MAX_CACHED = 32;

interface Entry {
  value?: { data: unknown; savedAt: number };
  pending?: Promise<unknown>;
}

export class MetadataCache {
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();

  constructor(private readonly now = Date.now) {}

  key(
    identity: { networkId: string; nodeId: string },
    plugin: { id: string; version: string; bindingRevision?: number },
    method: string,
  ) {
    return JSON.stringify([
      identity.networkId,
      identity.nodeId,
      plugin.id,
      plugin.version,
      plugin.bindingRevision ?? 0,
      method,
    ]);
  }

  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };

  peek<T>(key: string, maxAgeMs = RETAIN_MS) {
    const saved = this.#entries.get(key)?.value;
    return saved && this.now() - saved.savedAt < Math.min(RETAIN_MS, maxAgeMs)
      ? (saved.data as T)
      : undefined;
  }

  load<T>(key: string, fetch: () => Promise<T>, refresh = false): Promise<T> {
    const current = this.#entries.get(key);
    if (current?.pending) return current.pending as Promise<T>;
    if (
      !refresh &&
      current?.value &&
      this.now() - current.value.savedAt < FRESH_MS
    )
      return Promise.resolve(current.value.data as T);

    const entry: Entry = { value: current?.value };
    const pending = fetch();
    entry.pending = pending;
    this.#entries.set(key, entry);
    pending.then(
      (data) => {
        if (this.#entries.get(key) !== entry) return;
        this.#entries.delete(key);
        this.#entries.set(key, { value: { data, savedAt: this.now() } });
        this.trim();
        for (const notify of this.#listeners) notify();
      },
      () => {
        if (this.#entries.get(key) !== entry) return;
        // A failed refresh must neither evict good models nor be cached.
        if (entry.value && this.peek(key) !== undefined)
          this.#entries.set(key, { value: entry.value });
        else this.#entries.delete(key);
      },
    );
    return pending;
  }

  invalidate(key: string) {
    if (this.#entries.delete(key))
      for (const notify of this.#listeners) notify();
  }

  invalidatePrefix(prefix: string) {
    if (!prefix) return;
    let changed = false;
    for (const key of this.#entries.keys()) {
      if (key.startsWith(prefix)) {
        this.#entries.delete(key);
        changed = true;
      }
    }
    if (changed) for (const notify of this.#listeners) notify();
  }

  private trim() {
    const now = this.now();
    for (const [key, entry] of this.#entries) {
      if (
        !entry.pending &&
        (this.#entries.size > MAX_CACHED ||
          !entry.value ||
          now - entry.value.savedAt >= RETAIN_MS)
      )
        this.#entries.delete(key);
    }
  }
}
