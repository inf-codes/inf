const t = (id) => chrome.i18n.getMessage(id);
const form = document.querySelector("form");
const site = document.getElementById("site");
const status = document.getElementById("status");
const connect = document.getElementById("connect");
const stop = document.getElementById("stop");
const code = document.getElementById("code");
let tabId;
document.documentElement.lang = chrome.i18n.getUILanguage();
document.getElementById("label").textContent = t("code");
connect.textContent = t("connect");
stop.textContent = t("stop");

async function show() {
  const view = await chrome.runtime.sendMessage({ type: "view" });
  tabId = view.tabId;
  site.textContent = view.origin;
  status.textContent = t(view.status);
  form.hidden = view.status !== "confirm";
  stop.hidden = !["connected", "connecting"].includes(view.status);
  connect.disabled = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  connect.disabled = true;
  status.textContent = t("connecting");
  const pending = chrome.runtime.sendMessage({
    type: "connect",
    code: code.value.trim(),
    origin: site.textContent,
    tabId,
  });
  code.value = "";
  const result = await pending.catch(() => false);
  await show();
  if (!result) status.textContent = t("failed");
});
stop.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "disconnect" });
  await show();
});
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "changed") void show();
});
await show();
