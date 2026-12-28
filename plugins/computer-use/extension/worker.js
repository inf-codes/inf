import { performAction } from "./page.js";

let session;
const text = (value) => new TextEncoder().encode(value);
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");

async function active() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || tab.incognito || !/^https?:\/\//.test(tab.url)) return;
  const url = new URL(tab.url);
  if (
    url.username ||
    url.password ||
    ["chromewebstore.google.com", "chrome.google.com"].includes(url.hostname)
  )
    return;
  return { tabId: tab.id, windowId: tab.windowId, origin: url.origin };
}

function changed() {
  void chrome.runtime.sendMessage({ type: "changed" }).catch(() => {});
}

function end(item) {
  if (!item || item !== session) return;
  session = undefined;
  chrome.tabs.onActivated.removeListener(onActivated);
  chrome.tabs.onDetached.removeListener(onRemoved);
  chrome.tabs.onUpdated.removeListener(onUpdated);
  chrome.tabs.onRemoved.removeListener(onRemoved);
  chrome.tabs.onReplaced.removeListener(onReplaced);
  clearInterval(item.heartbeat);
  clearTimeout(item.timer);
  item.socket.close();
  item.finish(false);
  void chrome.action.setBadgeText({ text: "" });
  changed();
}

async function pair(item, packet) {
  if (
    !/^[\da-f]{32}$/.test(packet.nonce) ||
    !/^[\da-f]{64}$/.test(packet.proof)
  ) {
    throw Error("Invalid handshake");
  }
  const signature = Uint8Array.from(packet.proof.match(/../g), (v) =>
    Number.parseInt(v, 16),
  );
  const verified = await crypto.subtle.verify(
    "HMAC",
    item.key,
    signature,
    text(`Inf:host:${packet.nonce}`),
  );
  if (!verified || item !== session) throw Error("Unknown host");
  const proof = await crypto.subtle.sign(
    "HMAC",
    item.key,
    text(`Inf:tab:${packet.nonce}:${item.origin}`),
  );
  item.key = undefined;
  item.socket.send(JSON.stringify({ origin: item.origin, proof: hex(proof) }));
}

async function receive(item, event) {
  if (
    item !== session ||
    typeof event.data !== "string" ||
    event.data.length > 5000
  )
    return end(item);
  const packet = JSON.parse(event.data);
  if (item.key) return pair(item, packet);
  if (!item.connected) {
    if (packet.connected !== true) return end(item);
    item.connected = true;
    clearTimeout(item.timer);
    item.timer = setTimeout(() => end(item), 15 * 60 * 1000);
    item.heartbeat = setInterval(() => {
      if (item.socket.readyState === WebSocket.OPEN)
        item.socket.send('{"ping":true}');
      else end(item);
    }, 18000);
    await chrome.action.setBadgeText({ text: "ON" });
    item.finish(true);
    changed();
    return;
  }
  if (
    !/^[\da-f]{32}$/.test(packet.id) ||
    !["tabRead", "tabClick", "tabFill", "tabScroll"].includes(packet.tool)
  ) {
    return end(item);
  }
  const { tabId, documentId, documentKey } = item;
  const tab = await chrome.tabs.get(tabId);
  if (
    !tab.active ||
    tab.windowId !== item.windowId ||
    tab.incognito ||
    !tab.url ||
    new URL(tab.url).origin !== item.origin ||
    item !== session
  ) {
    return end(item);
  }
  const expected = item.controls?.[packet.control] ?? null;
  item.controls = undefined;
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    world: "ISOLATED",
    func: performAction,
    args: [{ ...packet, documentKey, expected }],
  });
  if (
    item !== session ||
    frame?.documentId !== documentId ||
    frame.frameId !== 0 ||
    !frame.result?.ok
  ) {
    return end(item);
  }
  item.controls = frame.result.controls;
  item.socket.send(JSON.stringify({ id: packet.id, ...frame.result }));
}

async function start({ code, origin, tabId }) {
  const match = /^([1-9]\d{3,4}):([\da-f]{32})$/.exec(code);
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535 || session)
    return false;
  const tab = await active();
  if (!tab || tabId !== tab.tabId || origin !== tab.origin) return false;
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    world: "ISOLATED",
    func: () => location.origin,
  });
  if (!frame?.documentId || frame.frameId !== 0 || frame.result !== origin)
    return false;
  const key = await crypto.subtle.importKey(
    "raw",
    text(match[2]),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  if (session) return false;
  const socket = new WebSocket(`ws://127.0.0.1:${match[1]}/inf`);
  return new Promise((finish) => {
    const item = {
      ...tab,
      documentId: frame.documentId,
      documentKey: crypto.randomUUID(),
      socket,
      key,
      finish,
      connected: false,
    };
    session = item;
    // The socket and these listeners live only for this explicit connection.
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onDetached.addListener(onRemoved);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.onReplaced.addListener(onReplaced);
    item.timer = setTimeout(() => end(item), 8000);
    socket.onclose = socket.onerror = () => end(item);
    socket.onmessage = (event) => {
      if (item.busy) return end(item);
      item.busy = true;
      void receive(item, event)
        .catch(() => end(item))
        .finally(() => {
          item.busy = false;
        });
    };
  });
}

async function handle(message) {
  if (message.type === "view") {
    if (session)
      return {
        status: session.connected ? "connected" : "connecting",
        origin: session.origin,
      };
    const tab = await active();
    return {
      status: tab ? "confirm" : "none",
      origin: tab?.origin ?? "",
      tabId: tab?.tabId,
    };
  }
  if (message.type === "disconnect") {
    end(session);
    return true;
  }
  if (message.type === "connect") return start(message);
  return false;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL("popup.html")
  )
    return false;
  void handle(message).then(respond, () => respond(false));
  return true;
});
function onActivated({ windowId, tabId }) {
  if (session?.windowId === windowId && session.tabId !== tabId) end(session);
}
function onUpdated(id, change) {
  if (id === session?.tabId && (change.status === "loading" || change.url))
    end(session);
}
function onRemoved(id) {
  if (id === session?.tabId) end(session);
}
function onReplaced(_, id) {
  if (id === session?.tabId) end(session);
}
