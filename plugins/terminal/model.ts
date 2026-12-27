import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";

export type Session = {
  id: string;
  title: string;
  projectId: string | null;
  exitCode: number | null;
};

export function metadata(value: Json | undefined) {
  if (
    isObject(value) &&
    typeof value.count === "number" &&
    Number.isSafeInteger(value.count) &&
    value.count >= 0 &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision)
  )
    return { count: value.count, revision: value.revision };
}

export function session(value: Json): Session {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.title !== "string" ||
    !(value.projectId === null || typeof value.projectId === "string") ||
    !(value.exitCode === null || typeof value.exitCode === "number")
  )
    throw Error("invalid session");
  const { id, title, projectId, exitCode } = value;
  return { id, title, projectId, exitCode };
}

export async function list(
  dispatch: Dispatch,
  node: string,
  signal: AbortSignal,
) {
  const result: Session[] = [];
  let after = "";
  while (!signal.aborted) {
    const page = await dispatch(node, {
      plugin: "terminal",
      action: "list",
      payload: after ? { after } : null,
    });
    if (
      !isObject(page) ||
      !Array.isArray(page.items) ||
      typeof page.more !== "boolean" ||
      (page.more && !page.items.length)
    )
      throw Error("invalid page");
    for (const raw of page.items) {
      const row = session(raw);
      if (row.id <= after) throw Error("invalid cursor");
      result.push(row);
      after = row.id;
    }
    if (!page.more) break;
  }
  return result;
}

export function decode(value: Json, cursor: number) {
  if (
    !isObject(value) ||
    typeof value.data !== "string" ||
    value.data.length > 65536 ||
    typeof value.next !== "number" ||
    !Number.isSafeInteger(value.next) ||
    typeof value.reset !== "boolean" ||
    typeof value.more !== "boolean" ||
    !(value.exitCode === null || typeof value.exitCode === "number")
  )
    throw Error("invalid output");
  const { end, cols, rows } = value;
  if (
    end !== undefined &&
    (typeof end !== "number" ||
      !Number.isSafeInteger(end) ||
      end < value.next ||
      end > value.next !== value.more)
  )
    throw Error("invalid end");
  let size: Size | undefined;
  if (cols !== undefined || rows !== undefined) {
    if (
      typeof cols !== "number" ||
      !Number.isInteger(cols) ||
      cols < 2 ||
      cols > 1000 ||
      typeof rows !== "number" ||
      !Number.isInteger(rows) ||
      rows < 1 ||
      rows > 500
    )
      throw Error("invalid size");
    size = { cols, rows };
  }
  const raw = atob(value.data);
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  const first = value.next - data.length;
  if (
    (value.reset ? first <= cursor : first !== cursor) ||
    (value.more && !data.length)
  )
    throw Error("invalid output offset");
  return {
    data,
    size,
    end,
    next: value.next,
    reset: value.reset,
    more: value.more,
    done: !value.more && value.exitCode !== null,
  };
}

const chunkSize = 12 * 1024;
export type Size = { cols: number; rows: number };

// Serialize input behind one in-flight RPC. A slow connection batches keystrokes.
// Never replay a command after an ambiguous acknowledgement.
export function writer(
  dispatch: Dispatch,
  node: string,
  id: string,
  failed: (reason: unknown) => void,
) {
  const encoder = new TextEncoder();
  let pending = new Uint8Array(0);
  let size: Size | undefined;
  let sending = false;
  let stopped = false;
  let detached = false;

  function stop() {
    stopped = true;
    pending = new Uint8Array(0);
    size = undefined;
  }

  async function flush() {
    if (sending || stopped) return;
    sending = true;
    try {
      while (!stopped && (pending.length || size)) {
        if (size) {
          const payload = { id, ...size };
          size = undefined;
          await dispatch(node, {
            plugin: "terminal",
            action: "resize",
            payload,
          });
        } else {
          const data = btoa(
            String.fromCharCode(...pending.subarray(0, chunkSize)),
          );
          pending = pending.subarray(chunkSize);
          await dispatch(node, {
            plugin: "terminal",
            action: "write",
            payload: { id, data },
          });
        }
      }
    } catch (reason) {
      if (!stopped) failed(reason);
      stop();
    } finally {
      sending = false;
    }
  }

  function send(text: string, binary = false) {
    if (!text || stopped || detached) return;
    const bytes = binary
      ? Uint8Array.from(text, (c) => c.charCodeAt(0))
      : encoder.encode(text);
    if (pending.length + bytes.length > 256 * 1024) {
      stop();
      failed("too_large");
      return;
    }
    const next = new Uint8Array(pending.length + bytes.length);
    next.set(pending);
    next.set(bytes, pending.length);
    pending = next;
    void flush();
  }

  return {
    stop,
    // Typing Enter and immediately minimizing a panel must still complete the
    // accepted input on its original session. Never retry a rejected write.
    detach() {
      detached = true;
      if (!pending.length) size = undefined;
    },
    send,
    resize(cols: number, rows: number) {
      if (stopped || detached) return;
      size = { cols: Math.min(cols, 1000), rows: Math.min(rows, 500) };
      void flush();
    },
  };
}
