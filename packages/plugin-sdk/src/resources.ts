import type { Input, Json, ProviderFile } from "./server";

// Only an SDK-created field can bind bytes. A lookalike object returned by
// another process or embedded in user JSON remains ordinary JSON.
class AttachmentField {
  constructor(
    readonly index: number,
    readonly prefix: string,
    readonly asPath = false,
  ) {}
  toJSON() {
    return this.prefix;
  }
}

/** Put this value directly in a NativeStream.write JSON string field.
 * Core appends this turn's UTF-8 text or base64 image after the prefix. */
export function attachmentValue(file: ProviderFile, prefix = "") {
  if ("attachmentIndex" in file)
    return new AttachmentField(file.attachmentIndex, prefix);
  return prefix + (file.mime === "text/plain" ? file.content : file.data);
}

/** Bind a staged input as an absolute, read-only path on the provider's host.
 * The path is sent only to the native stream, never to the plugin worker. */
export function attachmentPath(
  file: Extract<ProviderFile, { attachmentIndex: number }>,
  prefix = "",
) {
  return new AttachmentField(file.attachmentIndex, prefix, true);
}

function writeParams(id: string, message: Input) {
  const attachments: { path: string; index: number; asPath?: true }[] = [];
  function visit(value: unknown, path: string) {
    if (value instanceof AttachmentField) {
      attachments.push({
        path,
        index: value.index,
        ...(value.asPath && { asPath: true as const }),
      });
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (child && typeof child === "object")
          visit(
            child,
            path + "/" + key.replace(/~/g, "~0").replace(/\//g, "~1"),
          );
      }
    }
  }
  visit(message, "");
  return attachments.length ? { id, message, attachments } : { id, message };
}

/** Arguments, working directory and secret environment bindings live in the
 * operation manifest. A caller cannot override them with model-generated text. */
export type NativeOperation = { binary: string; operation: string };
export type NativeResult = { exitCode: number | null; stdout: string | null };
export type HttpRequest = { endpoint: string; body?: Json };
export type HttpResponse = { status: number; body: Json };
export type NativeStream = {
  cwd: string;
  /** The current provider operation can be retained between completed turns. */
  canKeepAlive?: boolean;
  /** Protocol key from a previous turn if Core returned an initialized stream. */
  reused?: string;
  write(message: Input): Promise<void>;
  read(timeoutMs?: number): Promise<Input>;
  readEvent(): Promise<
    { frame: Input } | { steer: { id: string; text: string } }
  >;
  closeInput(): Promise<void>;
  cancelWith(message: Input): Promise<void>;
  /** Pass a protocol key only after a successful turn with no pending work. */
  stop(keepAlive?: string): Promise<void>;
};
type SecretRef = { set: string; key: string };
export type SecretStatus = SecretRef & {
  configured: boolean;
  revision: number;
};

export function resources(
  call: <T>(method: string, params: object) => Promise<T>,
) {
  return {
    http: {
      /** Workers, providers and direct RPCs with http.direct use declared HTTPS endpoints only. */
      request: (input: HttpRequest) =>
        call<HttpResponse>("http.request", input),
    },
    process: {
      run: (input: NativeOperation) => call<NativeResult>("process.run", input),
      async spawn(
        input: NativeOperation & {
          captureImages?: boolean;
          reusable?: boolean;
        },
      ): Promise<NativeStream> {
        const { id, cwd, canKeepAlive, reused } = await call<
          Pick<NativeStream, "cwd" | "canKeepAlive" | "reused"> & { id: string }
        >("process.spawn", input);
        return {
          cwd,
          canKeepAlive,
          reused,
          write: (message) =>
            call<void>("process.write", writeParams(id, message)),
          readEvent: () =>
            call<{ frame: Input } | { steer: { id: string; text: string } }>(
              "process.readEvent",
              { id },
            ),
          read: (timeoutMs) => call<Input>("process.read", { id, timeoutMs }),
          closeInput: () => call<void>("process.closeInput", { id }),
          cancelWith: (message) =>
            call<void>("process.cancelWith", { id, message }),
          stop: (keepAlive) =>
            call<void>("process.stop", {
              id,
              keepAlive: canKeepAlive ? keepAlive : undefined,
            }),
        };
      },
    },
    secrets: {
      status: (ref: SecretRef) => call<SecretStatus>("secrets.status", ref),
    },
  };
}
