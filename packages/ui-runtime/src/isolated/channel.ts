// Only this static launcher runs in a window. No plugin bytes enter srcdoc or
// a DOM script tag. Keep the matching CSP hash in tauri.conf.json in sync.
export const launcher = `if (self !== top && self.origin === "null") {
  onmessage = event => {
    if (event.source !== parent || !event.ports[0]) return;
    onmessage = null;
    const url = URL.createObjectURL(new Blob([event.data], {type:"text/javascript"}));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.postMessage(null, [event.ports[0]]);
  };
}`;
export const launcherHash =
  "sha256-oaBE1j0mw+f0NBQWBJfSLryifOGUMmX3oizRmm5a5Lo=";
declare const __INF_ISOLATED_WORKER__: string;

// The worker inherits the opaque frame's policy. In particular it cannot
// reach native IPC, the network, the host origin's storage or a Window.
export function channel(
  js: string,
  receive: (data: unknown) => void,
  fail: () => void,
) {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.title = "Plugin worker";
  iframe.referrerPolicy = "no-referrer";
  iframe.sandbox.add("allow-scripts");
  const policy = `default-src 'none'; script-src '${launcherHash}' blob:; worker-src blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;
  iframe.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script>${launcher}</script>`;
  const { port1, port2 } = new MessageChannel();
  let stopped = false;
  let received = 0;
  let bytes = 0;
  let start = performance.now();
  port1.onmessageerror = fail;
  port1.onmessage = ({ data }) => {
    if (stopped) return;
    const now = performance.now();
    if (now - start >= 1000) {
      start = now;
      received = bytes = 0;
    }
    if (typeof data !== "string" || data.length > 262144) return fail();
    received++;
    bytes += data.length;
    if (received > 512 || bytes > 4 * 1024 * 1024) return fail();
    try {
      receive(JSON.parse(data));
    } catch {
      fail();
    }
  };
  iframe.onload = () => {
    iframe.onload = null;
    // Load both modules as one worker resource. WebKit rejects importScripts
    // for a second blob created inside an opaque-origin worker.
    if (!stopped)
      iframe.contentWindow?.postMessage(
        `${__INF_ISOLATED_WORKER__}\n;\n${js}`,
        "*",
        [port2],
      );
  };
  document.body.append(iframe);
  return {
    send(message: object) {
      if (!stopped) port1.postMessage(message);
    },
    close() {
      stopped = true;
      port1.close();
      port2.close();
      iframe.remove();
    },
  };
}
