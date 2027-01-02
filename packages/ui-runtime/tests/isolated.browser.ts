import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  newProfile,
  productionCatalog,
  root,
  start,
} from "../../../apps/core/tests/harness";
import config from "../../../apps/desktop/src-tauri/tauri.conf.json";
import { packIsolated } from "../isolated-pack";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

// Ask the native integration test to prepare a fresh approved installation.
// There is deliberately no RPC for passing a folder, consent flag or archive.
function approved() {
  const result = Bun.spawnSync(
    [
      "cargo",
      "test",
      "--locked",
      "--offline",
      "-p",
      "inf-core",
      "--test",
      "isolated_folder",
      "install_notes",
      "--",
      "--nocapture",
    ],
    { cwd: root },
  );
  const profile = /APPROVED_PROFILE=([^\r\n]+)/.exec(
    result.stdout.toString(),
  )?.[1];
  if (!profile || result.exitCode)
    throw Error(result.stdout.toString() + result.stderr.toString());
  return start(profile, productionCatalog);
}

const id = "example.notes";
const frame = 'iframe[title="example.notes · workbench.pages/v1"]';
const setting = 'iframe[title="example.notes · settings.pages/v1"]';

test("isolated TSX from a folder uses the real worker, pages, slots, SQLite and plugin switch", async () => {
  const core = approved();
  const { home, browser, errors, connect } = await desktopHarness();
  const page = browser.pages()[0];
  const shots =
    process.env.INF_UI_EVIDENCE && (process.env.BB_THREAD_STORAGE ?? home);
  const shot = async (label: string) => {
    if (shots)
      await page.screenshot({
        path: join(shots, `${label}.png`),
        animations: "disabled",
      });
  };
  try {
    const index = join(home, "client", "index.html");
    await Bun.write(
      index,
      (await Bun.file(index).text()).replace(
        "<head>",
        `<head><meta http-equiv="Content-Security-Policy" content="${config.app.security.csp}">`,
      ),
    );
    await page.route("https://**", (route) => route.abort());
    let picked = false;
    const calls: object[] = [];
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await connect(page, async (method, params) => {
      if (method === "plugins.installFolder") {
        expect(params).toEqual({});
        picked = true;
        return { id, version: "1.0.0" };
      }
      if (method === "views.call") calls.push(params);
      const result = await core.call(method, params);
      if (!picked && method === "views.list")
        result.views = result.views.filter((r: { id: string }) => r.id !== id);
      if (!picked && method === "state.snapshot")
        result.plugins = result.plugins.filter(
          (p: { id: string }) => p.id !== id,
        );
      return result;
    });
    await button("Plugins").click();
    await button("Install from folder").click();
    const details = page.getByRole("main", {
      name: "Quick notes",
      exact: true,
    });
    await details
      .getByText("Unsigned folder plugin", { exact: false })
      .waitFor();
    await shot("folder-info");
    const rail = page
      .getByRole("navigation", { name: "Tools" })
      .getByRole("button", { name: "Quick notes", exact: true });
    await rail.click();
    const content = page.frameLocator(frame);
    const input = content.getByRole("textbox", { name: "New note" });
    await input.fill("Confirm the release");
    // A preference edit from another client must reach the running worker.
    // The launcher, page and menu belong to the same plugin. Only labels
    // change, so the input keeps its draft and list() doesn't run again.
    async function setLocale(language: string) {
      const { revision } = await core.plugin("inf.preferences", "read");
      await core.plugin("inf.preferences", "patch", {
        expectedRevision: revision,
        includeLocale: true,
        changes: { "inf.codes.locale": language },
      });
      await page.locator(`html[lang="${language}"]`).waitFor();
    }
    await setLocale("pt-BR");
    await button("Notas rápidas").waitFor();
    await content.getByRole("button", { name: "Salvar nota" }).waitFor();
    expect(
      await content.getByRole("textbox", { name: "Nova nota" }).inputValue(),
    ).toBe("Confirm the release");
    await content.getByText("Notas recentes", { exact: true }).waitFor();
    await shot("folder-pt-br");
    await setLocale("ar");
    await content.locator('html[lang="ar"][dir="rtl"]').waitFor();
    await setLocale("en");
    await content.locator('html[lang="en"][dir="ltr"]').waitFor();
    await input.pressSequentially(" checklist");
    await content.getByText("29 / 2000").waitFor();
    await content.getByRole("button", { name: "Save note" }).click();
    await content
      .getByText("Confirm the release checklist", { exact: true })
      .waitFor();
    await expect.poll(() => input.inputValue()).toBe("");
    expect(calls).toHaveLength(2);
    expect(
      await page
        .locator(frame)
        .evaluate((frame) => (frame as HTMLIFrameElement).contentDocument),
    ).toBeNull();
    expect(await page.locator(frame).getAttribute("sandbox")).toBe(
      "allow-scripts",
    );
    expect(
      await page
        .locator('iframe[title="Plugin worker"]')
        .getAttribute("sandbox"),
    ).toBe("allow-scripts");
    await shot("folder-notes");
    await button("← Back").click();
    await button("Settings").click();
    await button("General").click();
    await page.locator("#interface-language").click();
    await page.getByRole("option", { name: /^Português.*Brasil/ }).click();
    await page
      .getByRole("navigation", { name: "Settings pages" })
      .getByRole("button", { name: "Notas rápidas" })
      .waitFor();
    await page.locator("#interface-language").click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await page
      .getByRole("button", { name: "Quick notes", exact: true })
      .last()
      .click();
    // The sandbox renders its button before the parent receives the frame
    // size. Wait for the host to enable pointer input and fit the content.
    const settingsFrame = page.locator(`${setting}[data-ready="true"]`);
    const openNotes = settingsFrame
      .contentFrame()
      .getByRole("button", { name: "Open notes" });
    await openNotes.waitFor();
    await page.waitForFunction((selector) => {
      const frame = document.querySelector(selector);
      return (
        frame &&
        frame.clientHeight > 1 &&
        getComputedStyle(frame).pointerEvents === "auto"
      );
    }, setting);
    await settingsFrame.scrollIntoViewIfNeeded();
    await openNotes.click();
    await page.locator(frame).waitFor();
    await content
      .getByText("Confirm the release checklist", { exact: true })
      .waitFor();
    await page.reload();
    await rail.click();
    await content
      .getByText("Confirm the release checklist", { exact: true })
      .waitFor();
    await button("Plugins").click();
    await page.locator('[id="plugin-card-example.notes"]').click();
    const toggle = (action: string) =>
      details.getByRole("switch", { name: `${action} ${id}` });
    await toggle("Disable").click();
    await toggle("Enable").waitFor();
    await rail.waitFor({ state: "detached" });
    expect(await page.locator('iframe[title="Plugin worker"]').count()).toBe(0);
    await toggle("Enable").click();
    await rail.waitFor();
    await details.getByRole("button", { name: "Roll back" }).click();
    await rail.waitFor({ state: "detached" });
    expect(
      (await core.call("views.list")).views.some(
        (r: { id: string }) => r.id === id,
      ),
    ).toBe(false);
    expect(errors).toEqual([]);
  } catch (e) {
    await shot("folder-error");
    console.error(
      errors,
      (await page.locator("body").innerText()).slice(0, 1200),
    );
    throw e;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 60000);

test("paired phone runs only the isolated UI of the selected computer", async () => {
  const core = approved();
  const second = start(newProfile(), productionCatalog);
  const { page, home, browser, connect, errors } = await mobileHarness();
  const shots =
    process.env.INF_UI_EVIDENCE && (process.env.BB_THREAD_STORAGE ?? home);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("https://raw.githubusercontent.com/**", (route) =>
      route.abort(),
    );
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          owner: false,
          deviceId: "phone",
          configured: true,
          nodeId: "",
          networkId: "my-network",
          peers: ["laptop", "desktop"].map((deviceId) => ({
            deviceId,
            role: "node",
            online: true,
          })),
        };
      if (method !== "network.call")
        throw Error(`Unexpected phone call ${method}`);
      const call = params as { peer: string; method: string; params: object };
      if (call.peer === "desktop") return second.call(call.method, call.params);
      if (call.peer !== "laptop") throw Error("Wrong computer");
      return core.call(call.method, call.params);
    });
    await page
      .getByRole("button", { name: "Quick notes", exact: true })
      .click();
    const panel = page.frameLocator(frame);
    await panel
      .getByRole("textbox", { name: "New note" })
      .fill("Sent from the phone");
    await panel.getByRole("button", { name: "Save note" }).click();
    await panel.getByText("Sent from the phone", { exact: true }).waitFor();
    expect((await core.plugin(id, "list"))[0].body).toBe("Sent from the phone");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTrue();
    if (shots)
      await page.screenshot({
        path: join(shots, "folder-phone.png"),
        animations: "disabled",
      });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("← Back").click();
    await button("Devices").click();
    await button("Use desktop").click();
    await button("Quick notes").waitFor({ state: "detached" });
    expect(await page.locator('iframe[title="Plugin worker"]').count()).toBe(0);
    await button("Devices").click();
    await button("Use laptop").click();
    await button("Quick notes").click();
    await panel.getByText("Sent from the phone", { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } catch (e) {
    console.log(
      "mobile",
      errors,
      (await page.locator("body").innerText()).slice(0, 1200),
    );
    if (shots)
      await page.screenshot({
        path: join(shots, "phone-error.png"),
        animations: "disabled",
      });
    throw e;
  } finally {
    await browser.close();
    await core.stop();
    await second.stop();
  }
}, 60000);

test("a slow catalog pauses data until the current grants are confirmed", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start(newProfile(), productionCatalog);
  const id = "sample.revision";
  const manifest = {
    id,
    version: "1.0.0",
    permissions: ["identity.read"],
    requires: { uiApi: "^1.0.0", slots: ["workbench.tools/v1"] },
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let revision = 1;
  let device = "Approved";
  let poll = false;
  let pending = false;
  let lastSnapshot = "";
  try {
    const dir = join(home, id);
    await Bun.write(
      join(dir, "plugin.json"),
      JSON.stringify({
        ...manifest,
        entries: { view: "ui.tsx" },
      }),
    );
    await Bun.write(
      join(dir, "ui.tsx"),
      `
      import {defineView, useCore} from "@inf.codes/ui-runtime"
      let leaked = false
      export default defineView(ui => ui.slots.add("workbench.tools/v1", () => {
        const device = useCore().state.identity?.deviceId
        if (device === "Unconfirmed") leaked = true
        return <button>{leaked ? "Leaked" : device}</button>
      }))
    `,
    );
    const { js } = JSON.parse(await packIsolated(dir, {}));
    const payload = JSON.stringify({ manifest, js, css: "" });
    const digest = new Bun.CryptoHasher("sha256").update(payload).digest("hex");
    await connect(page, async (method, params) => {
      if (method === "views.get" && (params as { id: string }).id === id)
        return { isolated: payload };
      if (method === "events.list" && poll) {
        poll = false;
        return [{ seq: 1 }];
      }
      const result = await core.call(method, params);
      if (method === "state.snapshot") {
        result.viewsRevision = revision;
        result.identity.deviceId = device;
        lastSnapshot = device;
      }
      if (method === "views.list") {
        result.revision = revision;
        result.views.push({
          id,
          digest,
          isolated: manifest,
          enabled: revision < 3,
          required: false,
          bundled: false,
        });
        if (revision === 2) {
          pending = true;
          await gate;
        }
      }
      return result;
    });
    const tool = page.locator('button[data-inf-view="sample.revision"]');
    await tool.waitFor();
    await expect.poll(() => tool.getAttribute("aria-label")).toBe("Approved");
    revision = 2;
    device = "Unconfirmed";
    poll = true;
    await expect.poll(() => pending).toBeTrue();
    device = "Resumed";
    poll = true;
    await expect.poll(() => lastSnapshot).toBe("Resumed");
    expect(await tool.getAttribute("aria-label")).toBe("Approved");
    release();
    await expect.poll(() => tool.getAttribute("aria-label")).toBe("Resumed");
    revision = 3;
    poll = true;
    await tool.waitFor({ state: "detached" });
    expect(await page.locator('iframe[title="Plugin worker"]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    release();
    await browser.close();
    await core.stop();
  }
}, 60000);

// A paired host can supply arbitrary bytes. No amount of metadata should
// change the window's execution context or grant access to native methods.
test("untrusted UI gets its own routes, document, stylesheet and filtered data only", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const responses = new Map<string, string>();
  const calls: string[] = [];
  const network: string[] = [];
  const rows: object[] = [];
  const area = "workbench.pages/v1";
  const add = async (id: string, code: string, tamper = false) => {
    const dir = join(home, id);
    const slots = ["workbench.tools/v1", area];
    if (id === "sample.boundary")
      slots.push(
        "workbench.header.trailing/v1",
        "workbench.right/v1",
        "workbench.panel.bottom/v1",
        "workbench.status/v1",
      );
    const manifest = {
      id,
      version: "1.0.0",
      permissions: [],
      requires: { uiApi: "^1.0.0", slots },
    };
    await Bun.write(
      join(dir, "plugin.json"),
      JSON.stringify({ ...manifest, entries: { view: "ui.tsx" } }),
    );
    await Bun.write(join(dir, "ui.tsx"), code);
    const { js } = JSON.parse(await packIsolated(dir, {}));
    const css =
      'body { --folder-css: yes; background-image: url("https://blocked.invalid/style"); }';
    const payload = JSON.stringify({ manifest, js, css });
    const digest = new Bun.CryptoHasher("sha256").update(payload).digest("hex");
    rows.push({
      id,
      digest,
      isolated: manifest,
      enabled: true,
      bundled: false,
      required: false,
    });
    responses.set(id, payload + (tamper ? " " : ""));
  };
  try {
    await core.useEchoFixture();
    const project = newProfile();
    expect(Bun.spawnSync(["git", "init", "--quiet", project]).exitCode).toBe(0);
    await core.plugin("inf.projects", "open", {
      path: project,
      title: "Hidden title",
    });
    // Prevent the parent transition from moving the sandbox under a click.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await add(
      "sample.boundary",
      `
      import {defineView, useCore, useArea, PageOutlet} from "@inf.codes/ui-runtime"
      import {useEffect,useState} from "react"
      globalThis.pluginRan=true
      const pages="workbench.pages/v1"
      export default defineView(ui=>{
        const area="sample.boundary.inside/v1"
        ui.navigation.defineArea(area)
        const child=ui.pages.register({area,id:"child",render:()=> <span>Nested page</span>})
        ui.slots.add("workbench.header.trailing/v1",({rightPanel})=>
          <button onClick={()=>rightPanel.show("sample.boundary")}>Show panel</button>)
        ui.slots.add("workbench.status/v1",({bottomPanel,statusBar,chat})=>
          <button onClick={()=>bottomPanel.show("sample.boundary")}>{statusBar || chat ? "Leaked" : "Show output"}</button>)
        ui.slots.add("workbench.panel.bottom/v1",({bottomPanel})=>
          <button onClick={()=>bottomPanel.show()}>{bottomPanel.active === "sample.boundary" ? "Hide output" : "Inactive"}</button>)
        ui.slots.add("workbench.right/v1",({rightPanel})=>{
          const nested=useArea(area)
          useEffect(()=>{nested.open(child)},[])
          return rightPanel.active==="sample.boundary" ? <PageOutlet area={nested}/> : null
        })
        const details=ui.pages.register({
          area:pages,id:"detail",validate:p=>typeof p.n==="number",
          render:({params})=>{
            const area=useArea(pages)
            return <button onClick={()=>area.back()}>Back from {params.n}</button>
          }
        })
        const main=ui.pages.register({area:pages,id:"main",keepMounted:true,render:()=>{
          const {state,plugin,...other}=useCore()
          const [result,set]=useState("pending")
          const [visits,visit]=useState(0)
          const area=useArea(pages)
          useEffect(()=>{
            Promise.allSettled([
              fetch("https://blocked.invalid/fetch"),
              plugin("inf.conversation","start",{}),
              plugin("sample.boundary","read",{})
            ]).then(items=>set(items.map(i=>i.status).join(" ")))
          },[])
          const safe=typeof document==="undefined" && typeof window==="undefined" &&
            typeof localStorage==="undefined" && typeof __TAURI__==="undefined" &&
            typeof ReactNativeWebView==="undefined" && self.origin==="null" &&
            !state.plugins && !state.identity && !state.projects.length &&
            !state.chats.length && !state.messages.length && !other.call && !other.local &&
            !area.canOpen("inf.settings/main")
          return <div>
            <strong>{safe?"Isolated":"Leaked"}</strong>
            <span>{result}</span>
            <button onClick={()=>{visit(v=>v+1);area.open(details,{n:7})}}>Next {visits}</button>
            <div dangerouslySetInnerHTML={{__html:"<b id='raw-html'>No</b>"}}/>
            <input type="file" />
            <img src="https://blocked.invalid/image"/>
            <iframe srcDoc="<p>subframe</p>"/>
          </div>
        }})
        ui.slots.add("workbench.tools/v1",function Tool(props){
          const area=useArea(pages)
          useEffect(()=>{area.open(main)},[])
          return <button onClick={()=>area.open(main)}>{!props.chat && !props.openChat && !props.openRepository ? "Probe" : "Leaked"}</button>
        })
      })
    `,
    );
    await add(
      "sample.undeclared",
      `
      export default ui=>{
        ui.slots.add("workbench.tools/v1",()=> <button>Partial</button>)
        ui.slots.add("workbench.header.trailing/v1",()=> <button>Unexpected</button>)
      }`,
    );
    await add(
      "sample.tampered",
      'export default ui=>ui.slots.add("workbench.tools/v1",()=> <button>Modified</button>)',
      true,
    );
    await page.route("https://**", (route) => {
      if (route.request().url().startsWith("https://blocked.invalid/"))
        network.push(route.request().url());
      return route.abort();
    });
    await connect(page, async (method, params) => {
      if (method === "views.call") calls.push(method);
      if (method === "views.get") {
        const { id } = params as { id: string };
        if (responses.has(id)) return { isolated: responses.get(id) };
      }
      const result = await core.call(method, params);
      if (method === "views.list") result.views.push(...rows);
      return result;
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const surface = 'iframe[title="sample.boundary · workbench.pages/v1"]';
    const view = page.frameLocator(surface).first();
    await button("Hidden title").click();
    await button("Probe").waitFor();
    expect(await page.locator(surface).count()).toBe(0);
    // The host resizes each sandbox after its first layout. Wait for the
    // child to paint at its final size so Chromium routes the click into it.
    async function clickSlot(slot: string, label: string) {
      const inline = slot !== "workbench.panel.bottom/v1";
      const control = page
        .frameLocator(
          `iframe[title="sample.boundary · ${slot}"]${inline ? "[data-ready=true]" : ""}`,
        )
        .getByRole("button", { name: label });
      await control.evaluate(
        () =>
          new Promise<void>((ready) =>
            requestAnimationFrame(() => requestAnimationFrame(() => ready())),
          ),
      );
      await control.click();
    }
    await clickSlot("workbench.header.trailing/v1", "Show panel");
    await page
      .frameLocator('iframe[title="sample.boundary · workbench.right/v1"]')
      .getByText("Nested page")
      .waitFor();
    await clickSlot("workbench.status/v1", "Show output");
    await clickSlot("workbench.panel.bottom/v1", "Hide output");
    await page
      .locator('iframe[title="sample.boundary · workbench.panel.bottom/v1"]')
      .waitFor({ state: "detached" });
    await button("Close sample.boundary").click();
    await button("Probe").click();
    await view.getByText("Isolated", { exact: true }).waitFor();
    await view.getByText("rejected rejected rejected").waitFor();
    expect(
      await view.locator("iframe, img, #raw-html, input[type=file]").count(),
    ).toBe(0);
    expect(
      await view
        .locator("body")
        .evaluate((body) =>
          getComputedStyle(body).getPropertyValue("--folder-css").trim(),
        ),
    ).toBe("yes");
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.body).getPropertyValue("--folder-css"),
      ),
    ).toBe("");
    expect(await page.evaluate(() => "pluginRan" in window)).toBeFalse();
    await view.getByRole("button", { name: "Next 0" }).click();
    await page
      .frameLocator(surface)
      .nth(1)
      .getByRole("button", { name: "Back from 7" })
      .click();
    await view.getByRole("button", { name: "Next 1" }).waitFor();
    await button("← Back").click();
    await button("Probe").click();
    await view.getByRole("button", { name: "Next 1" }).waitFor();
    await expect
      .poll(() => page.locator('iframe[title="Plugin worker"]').count())
      .toBe(1);
    expect(await button("Partial").count()).toBe(0);
    expect(await button("Unexpected").count()).toBe(0);
    expect(await button("Modified").count()).toBe(0);
    expect(calls).toEqual([]);
    expect(network).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 60000);
