import type { Input, Json } from "./server";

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
          write: (message) => call<void>("process.write", { id, message }),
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
