import { parseCommand, type VoiceNotice } from "../control/commands";
import type { Run } from "../control/tools";
import { record, ticket, uuid } from "../protocol";
import { socket } from "./protocol";

type LinkState =
  | {
      step:
        | "idle"
        | "closing"
        | "connecting"
        | "linked"
        | "offline"
        | "expired"
        | "superseded";
    }
  | { step: "approve" | "manual"; key: string };
export type LinkRequest =
  | { action: "enroll" | "resume"; nonce: string }
  | { action: "connect"; revision: number; pairing: string }
  | { action: "remember" | "forget"; revision: number };
type RPC = (request: LinkRequest) => Promise<unknown>;
type Client = Pick<
  WebSocket,
  "close" | "send" | "onmessage" | "onclose" | "onerror"
>;

// Owned by the current local profile's workbench. A transient disconnect
// cancels pending work, never retries a tool and never reopens the browser.
export class Link extends EventTarget {
  private state: LinkState = { step: "idle" };
  private client?: Client;
  private task?: { id: string; abort: AbortController };
  private worker?: (signal: AbortSignal, revision: number) => Run;
  private rpc?: RPC;
  private saved?: number;
  private saving?: { revision: number; done: Promise<unknown> };
  private timer?: ReturnType<typeof setTimeout>;
  private delay = 1000;
  constructor(private create: () => Client = () => new WebSocket(socket)) {
    super();
  }
  listen = (update: () => void) => {
    this.addEventListener("status", update);
    return () => this.removeEventListener("status", update);
  };
  read = () => this.state;
  get bound() {
    return !!this.worker && !!this.rpc;
  }
  // Never fall back to mirroring speech in a room after linking. A dropped
  // socket doesn't revoke the user's choice of transport.
  native = (revision?: number) =>
    !!revision ||
    !!this.saved ||
    !!this.saving ||
    !["idle", "offline"].includes(this.state.step);
  private update(state: LinkState) {
    this.state = state;
    this.dispatchEvent(new Event("status"));
  }
  bind(
    run: (signal: AbortSignal, revision: number) => Run,
    rpc: RPC,
    saved?: number,
  ) {
    this.delay = 1000;
    this.worker = run;
    this.rpc = rpc;
    this.saved = saved;
    if (saved) this.connect();
    else this.update({ step: "idle" });
    return () => {
      if (this.rpc !== rpc) return;
      this.worker = undefined;
      this.saving = undefined;
      this.rpc = undefined;
      this.saved = undefined;
      this.stop();
      this.update({ step: "idle" });
    };
  }
  private stop(revoke = false) {
    clearTimeout(this.timer);
    const previous = this.client;
    this.client = undefined;
    this.task?.abort.abort();
    this.task = undefined;
    if (revoke) {
      try {
        previous?.send(JSON.stringify({ type: "revoke" }));
      } catch {}
    }
    previous?.close();
  }
  revoke() {
    this.stop(true);
    this.saved = undefined;
    this.update({ step: "idle" });
  }
  async disconnect() {
    if (this.state.step === "closing") return;
    const pending = this.saving;
    const revision = this.saved ?? pending?.revision;
    const rpc = this.rpc;
    if (!revision || !rpc) return this.revoke();
    this.stop(true);
    this.update({ step: "closing" });
    // An unusually fast disconnect can race the initial vault confirmation.
    // Always forget *after* that exact revision has finished saving.
    await pending?.done.catch(() => {});
    try {
      const answer = await rpc({ action: "forget", revision });
      if (!record(answer) || answer.ok !== true) throw Error();
      if (this.rpc === rpc) {
        this.saved = undefined;
        this.update({ step: "idle" });
      }
    } catch {
      if (this.rpc === rpc) {
        this.saved = revision;
        this.update({ step: "expired" });
      }
    }
    this.dispatchEvent(new Event("change"));
  }
  private offline() {
    this.stop();
    this.update({ step: "offline" });
    if (this.saved && this.worker) {
      this.timer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(60000, this.delay * 2);
    }
  }
  connect() {
    const rpc = this.rpc;
    if (
      !this.worker ||
      !rpc ||
      this.client ||
      this.state.step === "closing" ||
      this.saving
    )
      return;
    clearTimeout(this.timer);
    const resume = !!this.saved;
    this.update({ step: "connecting" });
    let client: Client;
    try {
      client = this.create();
    } catch {
      return this.offline();
    }
    this.client = client;
    const current = () => client === this.client;
    const fail = () => {
      if (current()) this.offline();
    };
    this.timer = setTimeout(fail, 26000);
    client.onerror = fail;
    client.onclose = fail;
    let revision: number | undefined;
    let paired = false;
    const sent = new Set<string>();
    const frame = async (data: unknown) => {
      if (!current()) return;
      if (typeof data !== "string" || data.length > 32768) return fail();
      const value: unknown = JSON.parse(data);
      if (!record(value)) return fail();
      if (value.type === "challenge" && !revision && ticket(value.nonce)) {
        const proof = await rpc({
          action: resume ? "resume" : "enroll",
          nonce: value.nonce,
        });
        if (!current()) return;
        if (
          !record(proof) ||
          !ticket(proof.key) ||
          typeof proof.signature !== "string" ||
          typeof proof.revision !== "number" ||
          !Number.isSafeInteger(proof.revision) ||
          proof.revision <= 0 ||
          (resume && this.saved !== proof.revision)
        )
          return fail();
        revision = proof.revision;
        client.send(
          JSON.stringify({
            type: "proof",
            resume,
            key: proof.key,
            signature: proof.signature,
          }),
        );
        return;
      }
      if (!revision) return fail();
      if (value.type === "expired" || value.type === "superseded") {
        this.stop();
        this.update({ step: this.saved ? value.type : "idle" });
        return;
      }
      if (value.type === "pair" && !resume && !paired && ticket(value.key)) {
        paired = true;
        const key = value.key;
        const result = await rpc({ action: "connect", revision, pairing: key });
        if (!current()) return;
        if (
          !record(result) ||
          (result.step !== "approve" && result.step !== "manual")
        )
          return fail();
        clearTimeout(this.timer);
        this.timer = setTimeout(fail, 300000);
        this.update({ step: result.step, key });
        return;
      }
      if (
        value.type === "linked" &&
        (resume || paired) &&
        this.state.step !== "linked"
      ) {
        if (!resume) {
          const done = rpc({ action: "remember", revision });
          this.saving = { revision, done };
          try {
            const saved = await done;
            if (!record(saved) || saved.ok !== true) return fail();
          } finally {
            if (this.saving?.done === done) this.saving = undefined;
          }
          if (this.rpc !== rpc || this.state.step === "closing") return;
          if (!current() && this.state.step !== "offline") return;
          this.saved = revision;
          this.dispatchEvent(new Event("change"));
          if (!current()) return this.offline();
        }
        clearTimeout(this.timer);
        this.delay = 1000;
        this.update({ step: "linked" });
        return;
      }
      if (this.state.step !== "linked" || !uuid(value.id)) return fail();
      if (value.type === "cancel") {
        if (this.task?.id === value.id) {
          this.task.abort.abort();
          this.dispatchEvent(
            new CustomEvent("tool", { detail: { state: "error" } }),
          );
        }
        return;
      }
      if (
        value.type !== "invoke" ||
        !this.worker ||
        this.task ||
        sent.has(value.id)
      )
        return fail();
      const command = parseCommand(value.command);
      if (!command) return fail();
      const id = value.id;
      if (sent.size >= 2048) {
        const oldest = sent.values().next().value;
        if (oldest) sent.delete(oldest);
      }
      sent.add(id);
      const abort = new AbortController();
      this.task = { id, abort };
      const notice = (detail: VoiceNotice) =>
        this.dispatchEvent(new CustomEvent("tool", { detail }));
      const active = () => current() && !abort.signal.aborted;
      const run = this.worker(abort.signal, revision);
      notice({ state: "working", action: command.action });
      void (async () => {
        try {
          const result = await run(command);
          if (!active()) return;
          client.send(JSON.stringify({ id, type: "result", result }));
          const item = result.items.length === 1 ? result.items[0] : undefined;
          notice({
            state: "done",
            action: command.action,
            chatId: item?.chatId,
            title: item?.chatId ? item.label : undefined,
          });
        } catch {
          if (active()) {
            client.send(JSON.stringify({ id, type: "error" }));
            notice({ state: "error", action: command.action });
          }
        } finally {
          if (this.task?.abort === abort) this.task = undefined;
        }
      })().catch(fail);
    };
    // A fast browser approval can arrive before the companion RPC returns.
    // Order handshake frames, but let cancellation interrupt a running tool.
    let pending = Promise.resolve();
    client.onmessage = ({ data }) => {
      pending = pending.then(() => frame(data)).catch(fail);
    };
  }
}
