import { useCore } from "@inf.codes/ui-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Flow, prompt, type Ticket } from "./control/commands";
import { type Entry, record, type Status } from "./protocol";

const plugin = "inf.dots";
type Pending = { request: string; text: string; id?: string };

// The floating room is independent of Inf chats. Poll while open or while
// an authorized command is waiting for its reply, including during a call.
export function useRoom(
  data: Status,
  open: boolean,
  refresh: () => void,
  ticket: (value: Ticket | undefined) => void,
  control: boolean,
  watching: boolean,
) {
  const { local, selected } = useCore();
  const [entries, receive] = useState<Entry[]>();
  const [draft, write] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const posting = useRef(false);
  const lastSent = useRef(0);
  const next = useRef<() => void>(() => {});
  const read = useCallback(() => next.current(), []);
  // Pin late hangups and receipts to the original computer, even if the
  // active computer changed while the WebRTC offer was in flight.
  const request = useCallback(
    <T>(method: string, params: object = {}) => {
      const call = {
        plugin,
        method,
        params: {
          dot: data.selected,
          expectedRevision: data.revision,
          ...params,
        },
      };
      return selected === null
        ? local<T>("plugin.call", call)
        : local<T>("network.call", {
            peer: selected,
            method: "plugin.call",
            params: call,
          });
    },
    [local, selected, data.selected, data.revision],
  );

  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: number | undefined;
    let reading = false;
    let queued = false;
    function schedule(delay: number) {
      window.clearTimeout(timer);
      if (!active || (!watching && document.hidden)) return;
      timer = window.setTimeout(load, delay);
    }
    function wake() {
      schedule(0);
    }
    async function load() {
      if (!active || (!watching && document.hidden)) return;
      if (reading || posting.current) {
        queued = true;
        return;
      }
      queued = false;
      reading = true;
      setLoading(true);
      try {
        const items = await request<Entry[]>("history");
        if (!active) return;
        setOffline(false);
        receive(items);
        setPending((current) =>
          current?.id && items.some((item) => item.id === current.id)
            ? undefined
            : current,
        );
        const elapsed = Date.now() - lastSent.current;
        schedule(elapsed < 30000 ? 2500 : elapsed < 90000 ? 6000 : 16000);
      } catch (e) {
        if (!active) return;
        setOffline(true);
        if (
          record(e) &&
          ["dots_access", "dots_setup", "revision_conflict"].includes(
            String(e.code),
          )
        )
          refresh();
      } finally {
        reading = false;
        if (active) {
          setLoading(false);
          if (queued) wake();
        }
      }
    }
    next.current = wake;
    wake();
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      active = false;
      next.current = () => {};
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [request, open, refresh, watching]);

  const maxLength = control ? 10000 - prompt("", "0".repeat(36)).length : 10000;
  const canSend =
    !!draft.trim() &&
    draft.length <= maxLength &&
    !uncertain &&
    !(pending && !pending.id);

  // All three sends (typed request, spoken request and tool report) use the
  // same pinned room and checked receipt. Only the first send for a spoken
  // utterance claims its key. Neither media nor call IDs go into room text.
  async function post(
    text: string,
    nonce: string,
    flow?: Flow,
    revision = data.revision,
  ) {
    let voiceKey: string | undefined;
    if (flow?.voice && flow.voice.request === nonce) {
      const { call, utterance } = flow.voice;
      const key = new TextEncoder().encode(
        JSON.stringify([data.connection, data.selected, call, utterance]),
      );
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
      voiceKey = Array.from(digest, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    }
    flow?.signal.throwIfAborted();
    const sent = await request<{
      id?: string;
      request?: string;
      duplicate?: boolean;
    }>("message", {
      expectedRevision: revision,
      text,
      request: nonce,
      ...(flow && { control: data.control }),
      ...(voiceKey && { voiceKey }),
    });
    flow?.signal.throwIfAborted();
    if (voiceKey && sent.duplicate) return;
    if (sent.request !== nonce || !sent.id) throw Error();
    lastSent.current = Date.now();
    return sent.id;
  }

  async function send(flow?: Flow) {
    if (!canSend || posting.current) return;
    const message = { text: draft.trim(), request: crypto.randomUUID() };
    const text = flow
      ? prompt(message.text, message.request, flow)
      : message.text;
    posting.current = true;
    ticket(undefined);
    write("");
    setPending(message);
    try {
      const id = await post(text, message.request, flow);
      if (!id) throw Error();
      setPending({ ...message, id });
      if (flow && !flow.signal.aborted) {
        ticket({
          flow,
          id,
          request: message.request,
          sent: text,
          expires: Date.now() + 120000,
        });
      }
    } catch {
      // Never replay a POST. Preserve the unsent text without replacing a
      // second draft written while waiting for the receipt.
      setPending(undefined);
      write((current) =>
        current ? `${message.text}\n${current}` : message.text,
      );
      setUncertain(true);
      refresh();
    } finally {
      posting.current = false;
      read();
    }
  }
  return {
    entries,
    pending,
    draft,
    write,
    canSend,
    send,
    post,
    loading,
    read,
    offline,
    maxLength,
    uncertain,
    dismiss: () => setUncertain(false),
    request,
  };
}
