import { randomBytes } from "node:crypto";

// The handoff only prepares a browser. The OAuth start and callback must
// belong to ChatGPT in that browser. Never submit the consent form in JS.
function page(
  ru: boolean,
  title: string,
  body: string,
  script = "",
  status = 200,
) {
  const nonce = randomBytes(24).toString("base64url");
  return new Response(
    `<!doctype html>
<html lang="${ru ? "ru" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;font:16px/1.5 system-ui}body{max-width:30rem;margin:9vh auto;padding:1.6rem}
h1{font-size:1.55rem;line-height:1.25}input,button{box-sizing:border-box;font:inherit;border:1px solid #8886;border-radius:12px;padding:12px}
input{width:100%;margin:8px 0 0}button,summary{cursor:pointer}button{background:CanvasText;color:Canvas;padding-inline:20px;font-weight:550;margin-top:8px}
button+button{color:CanvasText;background:transparent;margin-left:8px}p{color:color-mix(in srgb,CanvasText 75%,Canvas)}strong{letter-spacing:-.04em;font-size:1.35rem}
section{margin:1.3rem 0;padding:1rem;background:#8881;border:1px solid #8884;border-radius:12px}section p{margin:0}section p+details{margin-top:12px}
</style>
<main><strong>Inf</strong><h1>${title}</h1>${body}</main>
${script ? `<script nonce="${nonce}">${script}</script>` : ""}</html>`,
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        // Same-origin POSTs need an Origin, including in Chromium.
        "Referrer-Policy": "same-origin",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://chatgpt.com`,
        "X-Frame-Options": "DENY",
      },
    },
  );
}

const retry = (ru: boolean) =>
  ru
    ? "В Inf откройте «Настройки → Dots → Управление Inf» и снова нажмите «Подключить ChatGPT». Завершите подключение в том же браузере в течение пяти минут."
    : "In Inf, open Settings → Dots → Manage Inf and select Connect ChatGPT again. Finish in the same browser within five minutes.";

export function expired(ru: boolean) {
  return page(
    ru,
    ru ? "Проверьте подключение в Inf" : "Check the connection in Inf",
    `<p>${retry(ru)}</p>`,
    "",
    400,
  );
}

// Older companions also delivered a fragment, but with a desktop-initiated
// OAuth URL. Discard its state and let the web client own the full flow.
const handoff = `
const key = location.hash.slice(1);
history.replaceState(null,"","/dots/oauth/authorize");
const post = data => fetch("/dots/oauth/approve", {method:"POST",body:new URLSearchParams(data),credentials:"same-origin",redirect:"error",cache:"no-store"});
const prepare = async () => {
  try {
    if (/^[A-Za-z0-9_-]{43}$/.test(key) && (await post({browser:"1",pair:key})).status === 204) {
      location.replace("https://chatgpt.com/plugins");
      return;
    }
  } catch {}
  document.getElementById("retry").hidden=false;
};
`;

export function prepareBrowser(ru: boolean) {
  return page(
    ru,
    ru ? "Подключение к ChatGPT" : "Connecting to ChatGPT",
    `<p>${ru ? "В разделе «Плагины» откройте Inf и нажмите «Подключить»." : "Open Inf under Plugins and select Connect."}</p>
 <p hidden id="retry" role="alert">${retry(ru)}</p>`,
    `${handoff}void prepare();`,
  );
}

export function consent(id: string, ru: boolean, bound: boolean) {
  const title = ru
    ? "Разрешить ChatGPT управлять Inf?"
    : "Give ChatGPT full access to Inf?";
  return page(
    ru,
    title,
    `
<p>${ru ? "ChatGPT и ваши Dots смогут читать чаты и заметки, создавать задачи и запускать агентов. Агенты могут выполнять команды, менять файлы и расходовать средства." : "ChatGPT and your Dots can read chats and notes, manage tasks and launch agents. Agents can run commands, change files and incur costs."}</p>
<p>${ru ? "Команды и результаты проходят через сервер Inf. Продолжайте, только если сами начали подключение в Inf. Отозвать доступ можно в настройках Dots." : "Requests and results pass through the Inf server. Continue only if you started this connection in Inf. You can revoke access in Dots settings."}</p>
<form action="/dots/oauth/approve" method="post">
<input type="hidden" name="id" value="${id}">
${
  bound
    ? ""
    : `<section id="pairing"><p>${ru ? "На компьютере откройте Inf → Настройки → Dots → Управление Inf. Нажмите «Подключить ChatGPT» и вернитесь на эту вкладку." : "On your computer, open Inf → Settings → Dots → Manage Inf. Select Connect ChatGPT and return to this tab."}</p>
<details><summary>${ru ? "Ввести код из Inf вручную" : "Enter a code from Inf manually"}</summary>
<input aria-label="${ru ? "Код подключения из Inf" : "Connection code from Inf"}" type="password" name="pair" required pattern="[a-zA-Z0-9_\\-]{43}" maxlength="43" autocomplete="off"></details></section>`
}
<button type="submit" id="confirm"${bound ? "" : " disabled"}>${ru ? "Подключить" : "Connect ChatGPT"}</button><button type="submit" name="cancel" value="1" formnovalidate>${ru ? "Отмена" : "Cancel"}</button>
</form>
<p hidden id="retry" role="alert">${retry(ru)}</p>`,
    handoff +
      `
const form=document.forms[0], confirmButton=document.getElementById("confirm");
if(key){
  form.hidden=true;
  void prepare();
} else if (form.elements.pair) {
  const input=form.elements.pair;
  input.addEventListener("input",()=>{confirmButton.disabled=!input.validity.valid;});
  let checking=false;
  async function check() {
    if(checking || !input.isConnected || input.value || document.hidden) return;
    checking=true;
    try {
      const result=await post({check:"1",id:form.elements.namedItem("id").value});
      if(result.status===204) {
        document.getElementById("pairing").remove();
        confirmButton.disabled=false;
      }
    } catch {} finally { checking=false; }
  }
  window.addEventListener("focus",check);
  document.addEventListener("visibilitychange",check);
}
`,
  );
}
