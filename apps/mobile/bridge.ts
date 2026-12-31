interface Native {
  call(request: string): Promise<string>;
}
type Peer = { deviceId: string; role: string; online: boolean };
type Result = { deviceId: string };
type Params = Record<string, unknown>;
type Envelope = { error?: { message: string; code: string }; result?: unknown };

// The WebView sees only client RPC. The native module owns the profile path,
// pairing credentials, network keys, and all Noise sessions.
export function bridge(transport: Native) {
  async function rpc<T>(method: string, params: Params = {}): Promise<T> {
    const reply: Envelope = JSON.parse(
      await transport.call(JSON.stringify({ method, params })),
    );
    if (reply.error) throw reply.error;
    return reply.result as T;
  }
  let device: Result | undefined;
  let pairingError: string | undefined;
  let pairing = false;
  const ready = rpc<Result>("open").then(
    (info) => {
      device = info;
    },
    (e) => {
      if (e?.code !== "not_paired")
        pairingError = e?.message ?? "Could not open device";
    },
  );
  async function dispatch(method: string, params: Params) {
    await ready;
    switch (method) {
      case "network.list":
        return {
          deviceId: device?.deviceId ?? "",
          mobile: true,
          owner: false,
          configured: Boolean(device),
          networkId: "",
          nodeId: "",
          pairingError,
          peers: device ? await rpc<Peer[]>("peers") : [],
        };
      case "network.join": {
        if (device || pairing || typeof params.token !== "string")
          throw Error("Invalid invitation or already connected");
        pairing = true;
        pairingError = undefined;
        try {
          const info = await rpc("pair.begin", { token: params.token });
          rpc<Result>("pair.finish")
            .then(
              (info) => {
                device = info;
              },
              (e) => {
                pairingError = e.message ?? "Could not link device";
              },
            )
            .finally(() => {
              pairing = false;
            });
          return info;
        } catch (e) {
          pairing = false;
          throw e;
        }
      }
      case "network.call": {
        if (
          !device ||
          typeof params.peer !== "string" ||
          typeof params.method !== "string"
        )
          throw Error("Select a connected node");
        const response = await rpc<Envelope>("request", {
          peer: params.peer,
          payload: { method: params.method, params: params.params },
        });
        if (response.error) throw response.error;
        return response.result;
      }
      default:
        throw Error("Choose a computer in Devices");
    }
  }
  return async (message: string) => {
    const { id, method, params } = JSON.parse(message);
    if (!Number.isSafeInteger(id) || !params || typeof params !== "object")
      throw Error("Invalid request");
    try {
      return { id, result: await dispatch(method, params) };
    } catch (reason) {
      return {
        id,
        error: (reason as Error)?.message ?? "Device request failed",
      };
    }
  };
}
