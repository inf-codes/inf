import type { Input, Json } from "./server";

/** Arguments, working directory and secret environment bindings live in the
 * operation manifest. A caller cannot override them with model-generated text. */
export type NativeOperation = { binary: string; operation: string };
export type NativeResult = { exitCode: number | null; stdout: string | null };
export type HttpRequest = { endpoint: string; body?: Json };
export type HttpResponse = { status: number; body: Json };
export type NativeStream = {
  cwd: string;
  write(message: Input): Promise<void>;
  read(): Promise<Input>;
  readEvent(): Promise<
    { frame: Input } | { steer: { id: string; text: string } }
  >;
  closeInput(): Promise<void>;
  cancelWith(message: Input): Promise<void>;
  stop(): Promise<void>;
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
        input: NativeOperation & { captureImages?: boolean },
      ): Promise<NativeStream> {
        const { id, cwd } = await call<{ id: string; cwd: string }>(
          "process.spawn",
          input,
        );
        return {
          cwd,
          write: (message) => call<void>("process.write", { id, message }),
          readEvent: () =>
            call<{ frame: Input } | { steer: { id: string; text: string } }>(
              "process.readEvent",
              { id },
            ),
          read: () => call<Input>("process.read", { id }),
          closeInput: () => call<void>("process.closeInput", { id }),
          cancelWith: (message) =>
            call<void>("process.cancelWith", { id, message }),
          stop: () => call<void>("process.stop", { id }),
        };
      },
    },
    secrets: {
      status: (ref: SecretRef) => call<SecretStatus>("secrets.status", ref),
    },
  };
}
