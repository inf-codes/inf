import { isObject, type Query } from "./rpc";

export const RATE = 16_000;

export function encode(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}

// One in-flight frame and at most four seconds of backlog. A dropped or
// ambiguous reply disables the optional preview. Never resend a frame or
// promote the last partial to a draft if the final recording fails.
export class Preview {
  // Correlate stop with this gesture even if the opening reply is delayed.
  // The host also checks the authenticated device on every request.
  readonly session = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  private opened = false;
  private sequence = 0;
  private busy = false;
  private ended = false;
  private readonly buffer = new DataView(new ArrayBuffer(RATE * 4 * 2));
  private size = 0;
  private readonly threshold: number;

  constructor(
    private readonly query: Query,
    selection: Record<string, string>,
    mode: "stream" | "window",
    private readonly update: (partial?: string) => void,
  ) {
    this.threshold = mode === "stream" ? 5120 : 12800;
    void this.open(selection);
  }

  private async open(selection: Record<string, string>) {
    try {
      const result = await this.query("voice.transcribeLocal", {
        ...selection,
        preview: "open",
        session: this.session,
      });
      if (!isObject(result) || result.ok !== true) throw Error();
      this.opened = true;
      if (this.ended) this.close();
      else void this.send();
    } catch {
      this.fail();
    }
  }

  push(samples: Float32Array) {
    if (this.ended) return;
    if ((this.size + samples.length) * 2 > this.buffer.byteLength) {
      this.fail();
      return;
    }
    for (const sample of samples) {
      const pcm = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      this.buffer.setInt16(this.size++ * 2, pcm, true);
    }
    void this.send();
  }

  private async send() {
    if (this.busy || this.ended || !this.opened || this.size < this.threshold)
      return;
    this.busy = true;
    try {
      const pcm = encode(new Uint8Array(this.buffer.buffer, 0, this.size * 2));
      this.size = 0;
      const result = await this.query("voice.transcribeLocal", {
        preview: "feed",
        session: this.session,
        sequence: this.sequence++,
        pcm,
      });
      if (this.ended) return;
      if (
        !isObject(result) ||
        typeof result.partial !== "string" ||
        result.partial.length > 65536
      )
        throw Error();
      this.update(result.partial.trim());
      this.busy = false;
      void this.send();
    } catch {
      this.fail();
    }
  }

  fail() {
    if (this.ended) return;
    this.update();
    this.close();
  }

  close() {
    this.ended = true;
    this.size = 0;
    if (!this.opened) return;
    this.opened = false;
    void this.release(this.session);
  }

  private async release(session: string) {
    try {
      await this.query("voice.transcribeLocal", { preview: "close", session });
    } catch {
      // The final recording also retires our preview. A lost close or a
      // cancelled recording with no final pass is covered by the idle limit.
    }
  }
}
