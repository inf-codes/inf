import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("Inf Control delegates independently and the optional Agent Graph follows its tasks", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start();
  const refreshed = Promise.withResolvers<void>();
  try {
    await core.useEchoFixture();
    const { chat: worker } = await core.open("Worker");
    const { chat: owner, project } = await core.open("Coordinator");
    const overview = () => core.plugin("inf.inf-control", "overview");
    const page = browser.pages()[0];
    // Both changes must work even when a remote overview takes longer
    // than the next click. Only the configure receipt has the new revision.
    let holdOverview = false;
    await connect(page, async (method, params) => {
      if (
        method === "plugin.call" &&
        "plugin" in params &&
        params.plugin === "inf.inf-control" &&
        "method" in params
      ) {
        if (params.method === "configure") holdOverview = true;
        if (params.method === "overview" && holdOverview)
          await refreshed.promise;
      }
      return core.call(method, params);
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const shot = async (name: string) => {
      if (!process.env.INF_UI_EVIDENCE) return;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await page.screenshot({
        path: join(home, `${name}.png`),
        animations: "disabled",
      });
    };
    const chatTasks = page.getByRole("button", { name: /^Chat tasks/ });
    const inbox = page
      .getByRole("dialog", { name: "Chat tasks" })
      .or(page.getByRole("complementary", { name: "Chat tasks" }));
    const graph = page.getByRole("main", { name: "Agent Graph" });

    await button("Settings").click();
    await button("Inf Control").click();
    await page.getByRole("combobox", { name: "Message limit" }).waitFor();
    expect(await button("Agent Graph").count()).toBe(0);
    await page.getByRole("combobox", { name: "Message limit" }).click();
    await page.getByRole("option", { name: "Up to 4 messages" }).click();
    await button("Change limit").click();
    await expect.poll(async () => (await overview()).limit).toBe(4);
    await button("Change limit").waitFor({ state: "hidden" });
    await page
      .getByRole("switch", { name: "Auto-archive worker chats" })
      .click();
    await expect.poll(async () => (await overview()).autoArchive).toBe(true);
    refreshed.resolve();
    await shot("inf-control-settings");
    await button("Close settings").click();

    await page
      .getByRole("heading", { name: "Coordinator", exact: true })
      .waitFor();
    // A worktree proposal is visible in the source chat. Declining it
    // must not launch a worker, add a chat or create a Git worktree.
    const review = await core.plugin("inf.inf-control", "request", {
      chatId: owner.id,
      arguments: {
        action: "start",
        title: "Worktree review",
        message: "Review changes in isolation",
        worktree: "new:review-ui",
      },
    });
    expect(review.status).toBe("awaiting_confirmation");
    await button("Review request for Worktree review").click();
    await page
      .getByText(`${project.path}-review-ui`, { exact: true })
      .waitFor();
    await page.getByText("inf/review-ui", { exact: true }).waitFor();
    await shot("inf-control-review");
    await page.setViewportSize({ width: 320, height: 640 });
    expect(
      await page
        .getByRole("dialog")
        .evaluate((el) => el.clientWidth === el.scrollWidth),
    ).toBe(true);
    await shot("inf-control-review-mobile");
    await button("Decline").click();
    await button("Confirm").waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1200, height: 800 });
    expect((await overview()).proposals).toHaveLength(0);
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
    expect(await button("Delegate task").count()).toBe(0);
    // Keep enough history to scroll past the entire panel on the phone.
    const task =
      "Check the release notes for all three platforms. Compare the desktop and phone instructions, verify the installation steps, and list any differences in the update and rollback sections. Send a short report when you finish.";
    const assignment = await core.plugin("inf.inf-control", "request", {
      chatId: owner.id,
      arguments: { action: "send", chat: worker.id, message: task },
    });
    expect(assignment.chatId).toBe(worker.id);
    await chatTasks.click();
    await inbox.getByText(task, { exact: true }).waitFor();
    await inbox
      .getByRole("tab", { name: "Chat tasks", selected: true })
      .waitFor();
    expect(await page.getByRole("dialog", { name: "Chat tasks" }).count()).toBe(
      0,
    );
    const pane = await page.locator("[data-chat-pane]").boundingBox();
    const dock = await inbox.boundingBox();
    if (!pane || !dock) throw Error("Missing adjacent chat and task views");
    expect(pane.x + pane.width).toBe(dock.x);
    expect(dock.y).toBe(pane.y);
    expect(dock.height).toBe(pane.height);
    await inbox.getByRole("tab", { name: "Files" }).click();
    await page.getByRole("tab", { name: "Chat tasks" }).click();
    await inbox.getByText(task, { exact: true }).waitFor();
    await inbox.getByText("Task sent", { exact: true }).waitFor();
    const checkTaskSheet = async () => {
      await expect
        .poll(() =>
          inbox.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return [
              rect.top,
              innerWidth - rect.right,
              innerHeight - rect.bottom,
            ];
          }),
        )
        .toEqual([0, 0, 0]);
      expect(await inbox.locator('[data-slot="sheet-footer"]').count()).toBe(0);
      expect(
        await inbox.evaluate((el) => {
          const panel = getComputedStyle(el);
          return [
            panel.backdropFilter,
            panel.backgroundColor.startsWith("rgb("),
          ];
        }),
      ).toEqual(["none", true]);
    };
    expect(await inbox.evaluate((el) => el.clientWidth < innerWidth / 2)).toBe(
      true,
    );
    await shot("inf-control-tasks-desktop");
    const [delivery] = (await overview()).deliveries;
    expect(delivery).toMatchObject({
      taskId: assignment.taskId,
      from: owner.id,
      to: worker.id,
      text: task,
      assignment: true,
    });
    expect(
      await inbox.getByRole("button", { name: "Agent Graph" }).count(),
    ).toBe(0);
    await button("Close chat tasks").click();
    await button("Plugins").click();
    await page.getByLabel("Search plugins").fill("Agent Graph");
    await button("Details for Agent Graph").click();
    const graphDetails = page.getByRole("main", {
      name: "Agent Graph",
      exact: true,
    });
    await graphDetails.getByText("Interface", { exact: true }).waitFor();
    await graphDetails.getByText(/rpc:inf.inf-control\/overview/).waitFor();
    const graphToggle = (action: string) =>
      graphDetails.getByRole("switch", { name: `${action} inf.agent-graph` });
    await graphToggle("Enable").waitFor();
    await shot("agent-graph-disabled");
    await graphToggle("Enable").click();
    await graphToggle("Disable").waitFor();
    await button("Close plugins").click();
    await button("Agent Graph").waitFor();
    await chatTasks.click();
    await inbox.getByRole("button", { name: "Agent Graph" }).click();
    await graph.getByRole("region", { name: "Assignment graph" }).waitFor();
    expect(await graph.getAttribute("data-inf-view")).toBe("inf.agent-graph");
    await graph
      .locator('[aria-current="true"]')
      .filter({ hasText: "Worker" })
      .waitFor();
    await shot("inf-control-graph");
    await button("From Coordinator to Worker").click();
    await page
      .getByRole("list", { name: "Task messages" })
      .getByText(task)
      .waitFor();
    await button("Open worker chat").click();
    await page.getByRole("heading", { name: "Worker", exact: true }).waitFor();

    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark" });
    const rail = page.getByRole("navigation", { name: "Tools" });
    expect(await rail.evaluate((el) => el.clientWidth === el.scrollWidth)).toBe(
      true,
    );
    await shot("inf-control-worker-mobile");
    await chatTasks.click();
    await button("Reply").click();
    const reply = page.getByRole("dialog", { name: "Reply to agent" });
    await reply.waitFor();
    expect(await reply.getByRole("combobox").count()).toBe(0);
    expect(await reply.getByRole("textbox").count()).toBe(1);
    const result = "Release notes checked";
    await reply.getByLabel("Message", { exact: true }).fill(result);
    await shot("inf-control-reply-mobile");
    await button("Send reply").click();
    await inbox.getByText(result, { exact: true }).waitFor();
    const messages = inbox.getByRole("list", { name: "Task messages" });
    expect(await messages.count()).toBe(1);
    expect(await messages.getByRole("listitem").count()).toBe(2);
    await messages.getByText("Task received", { exact: true }).waitFor();
    await messages.getByText("Reply sent", { exact: true }).waitFor();
    expect(await messages.locator("time[datetime]").count()).toBe(2);
    expect(await inbox.getByRole("button", { name: "Reply" }).count()).toBe(1);
    expect(await inbox.innerText()).not.toContain(delivery.taskId);
    await inbox.getByText("Details", { exact: true }).click();
    await inbox.getByText(delivery.taskId, { exact: true }).waitFor();
    await inbox.getByText("Details", { exact: true }).click();
    await button("Collapse task with Coordinator").click();
    await messages.waitFor({ state: "hidden" });
    await button("Expand task with Coordinator").click();
    await messages.waitFor();
    expect(
      await inbox.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    expect((await overview()).deliveries).toContainEqual(
      expect.objectContaining({
        from: worker.id,
        to: owner.id,
        text: result,
        assignment: false,
        taskId: delivery.taskId,
      }),
    );
    await checkTaskSheet();
    expect((await inbox.boundingBox())?.x).toBe(0);
    await shot("inf-control-tasks-mobile");
    await page.setViewportSize({ width: 1200, height: 800 });
    await shot("inf-control-thread-desktop");
    await page.setViewportSize({ width: 320, height: 640 });
    await inbox.getByRole("button", { name: "Agent Graph" }).first().click();
    await button("Messages between Coordinator and Worker").waitFor();
    expect(
      await graph.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    await shot("inf-control-graph-mobile");
    await button("Messages between Coordinator and Worker").click();
    await page
      .getByRole("list", { name: "Task messages" })
      .getByText(result)
      .waitFor();
    await button("Open worker chat").click();
    await chatTasks.click();
    await inbox.getByRole("button", { name: "Stop chain" }).first().click();
    expect(await button("Back").evaluate((el) => el.matches(":focus"))).toBe(
      true,
    );
    await button("Back").click();
    await inbox.getByText(result, { exact: true }).waitFor();
    await inbox.getByRole("button", { name: "Stop chain" }).click();
    await button("Stop").click();
    await chatTasks.click();
    await inbox.getByText("Chain closed").first().waitFor();
    expect(
      (await overview()).deliveries.map(
        (row: { stopped: boolean }) => row.stopped,
      ),
    ).toEqual([true, true]);
    await page.keyboard.press("Escape");
    await inbox.waitFor({ state: "hidden" });
    expect(await button("Delegate task").count()).toBe(0);
    const proofreader = "Proofreader for the complete release notes";
    await core.plugin("inf.inf-control", "request", {
      chatId: worker.id,
      arguments: {
        action: "start",
        title: proofreader,
        message: "Check spelling",
      },
    });
    const open = button(`Open ${proofreader}`);
    await open.waitFor();
    // The echo task finishing replaces the count with History and resizes
    // both buttons. Compare the two backgrounds at the same layout.
    await button("Chat tasks · History").waitFor();
    expect(
      await page
        .locator("[data-chat-widgets]")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    const toolbar = page.locator("[data-composer-actions]");
    const controls = await toolbar
      .locator(":scope > *")
      .evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().y),
      );
    expect(controls.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...controls) - Math.min(...controls)).toBeLessThan(2);
    // Messages must not show through the action bar, field or destination.
    await page.mouse.move(1, 1);
    const viewport = page.locator("[data-slot=message-viewport]");
    await viewport.evaluate((el) => (el.scrollTop = 0));
    const jump = button("Jump to latest");
    await jump.waitFor();
    const tasksBox = await chatTasks.boundingBox();
    const jumpBox = await jump.boundingBox();
    if (!tasksBox || !jumpBox) throw Error("Missing task bar controls");
    expect(jumpBox.x).toBeGreaterThanOrEqual(tasksBox.x + tasksBox.width);
    expect(Math.abs(jumpBox.y - tasksBox.y)).toBeLessThan(2);
    expect(await jump.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(
      "none",
    );

    const { PNG } = require("playwright-core/lib/utilsBundle");
    console.log("Geometry", JSON.stringify(await page.evaluate(()=>{
      return [".chat-history","[data-chat-composer]","[data-composer-actions]","[data-chat-link]","[data-chat-link] button","[data-chat-tasks]","[data-chat-destination]","[data-virtual-row]"].map(s=>{
        const e=document.querySelector(s), b=e.getBoundingClientRect(), c=getComputedStyle(e);
        return [s,b.x,b.y,b.width,b.height,c.backgroundColor,c.getPropertyValue("--composer-height"),s===".chat-history"?[getComputedStyle(e,"::after").height,getComputedStyle(e,"::after").backgroundColor,getComputedStyle(e,"::after").maskImage,getComputedStyle(e,"::after").backgroundImage]:c.borderRadius]});
    })));
    const after=".chat-history:has(~ [data-chat-composer])::after";
    const styles={
      current:"",equal:"",plain:"",layers:"[data-chat-composer]{isolation:isolate;}", anim:"[data-chat-composer]{transform: translateZ(0);}",mask:after+"{background:var(--background);mask-image:linear-gradient(transparent,black var(--jump-gap));}", inPlace:"", frame:"", clip:"", color:"", hiding:"",
      unmasked:after+"{mask-image:none; background:var(--background);}",
      direct:after+"{mask-image:none; background:linear-gradient(transparent,var(--background) var(--jump-gap));}",
      edge:after+"{mask-image:none; background:linear-gradient(transparent,var(--background)) top/100% var(--jump-gap) no-repeat, linear-gradient(var(--background) 0 0) bottom/100% var(--message-overlap) no-repeat;}",
      rectangular:"[data-composer-actions]{border-radius:0!important;}",
      opaque:"[data-chat-composer]{background:var(--background)}",
      transparent:after+"{display:none!important;}",
    };
    for(const [name,style] of Object.entries(styles)){
      for(const [key,surface] of Object.entries({open,chatTasks,form:page.getByRole("form",{name:"Message composer"}),destination:page.locator("[data-chat-destination]")})){
        if(!["current","mask","inPlace","frame","clip","color","transparent","layers","anim"].includes(name)&&key!=="open")continue;

        const sample = async (tone)=>{
          let color=tone;
          if(name==="equal")color="black";
          if(name==="color")color=tone==="black"?"red":"lime";
          const backdrop="[data-virtual-row]{background-color:"+color+"} "+style;
          if(name==="inPlace"||name==="frame"||name==="hiding"){
            await page.evaluate(({name,color})=>{
              for(const row of document.querySelectorAll("[data-virtual-row]")){
                row.style.backgroundColor = color;
                if(name==="hiding")row.style.visibility=color==="black"?"visible":"hidden";
              }
            },{name,color});
            if(name==="frame")await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            return surface.screenshot({animations:"disabled"});
          }
          if(name==="clip")return page.screenshot({animations:"disabled", style:backdrop, clip:await surface.boundingBox()});
          return surface.screenshot({animations:"disabled",style:backdrop});
        }
        const dark=await sample("black");
        const a=PNG.sync.read(dark);
        const summary=[];
        for(const color of ["white","black",...(["current","equal","mask","layers"].includes(name)?["white","black","white","black"]:[])]){
          const light=await sample(color);
          const b=PNG.sync.read(light);
          let max=0;const points=[];
          for(let j=0;j<a.data.length;j+=4){
            const delta=Math.max(...[0,1,2].map(n=>Math.abs(a.data[j+n]-b.data[j+n])));
            if(delta){
              points.push([j/4%a.width,Math.floor(j/4/a.width),a.data[j],b.data[j]]);
              max=Math.max(max,delta);
            }
          }
          summary.push([color,b.width,b.height,points.length,max,points.slice(0,4),points.slice(-2)]);
        }
        await page.evaluate(()=>{for(const r of document.querySelectorAll("[data-virtual-row]")){r.style.backgroundColor="";r.style.visibility=""}});
        console.log("PIXELS "+name+" "+key+" "+JSON.stringify([a.width,a.height,summary]));
      }
    }
    await shot("inf-control-overlay");
    for (const surface of [
      open,
      chatTasks,
      page.getByRole("form", { name: "Message composer" }),
      page.locator("[data-chat-destination]"),
    ]) {
      const sample = (color: string) =>
        surface.screenshot({
          animations: "disabled",
          style: `[data-virtual-row] { background-color: ${color} }`,
        });
      // Linux Chromium can vary corner antialiasing even on the same
      // background. Wait for a byte-identical pair across both colors.
      await expect
        .poll(
          async () => {
            const dark = await sample("black");
            const light = await sample("white");
            return dark.equals(light);
          },
          { message: surface.toString(), timeout: 3000 },
        )
        .toBe(true);
    }
    await jump.click();
    await jump.waitFor({ state: "hidden" });
    expect(await inbox.isVisible()).toBe(false);
    const last = await page.locator("[data-virtual-row]").last().boundingBox();
    const panel = await page.locator("[data-chat-composer]").boundingBox();
    if (!last || !panel) throw Error("Missing last message or composer");
    expect(last.y + last.height).toBeLessThanOrEqual(panel.y);
    // A provider link is an invitation, never an unsolicited chat switch.
    expect(
      await page
        .getByRole("heading", { name: "Worker", exact: true })
        .isVisible(),
    ).toBe(true);
    await chatTasks.click();
    await inbox.getByText("Check spelling", { exact: true }).waitFor();
    expect(await messages.count()).toBe(1);
    await button("Expand task with Coordinator").click();
    expect(await messages.count()).toBe(2);
    await inbox.getByText(result, { exact: true }).waitFor();
    await shot("inf-control-multiple-mobile");
    await inbox.getByRole("button", { name: `Open ${proofreader}` }).click();
    await inbox.waitFor({ state: "hidden" });
    await page
      .getByRole("heading", { name: proofreader, exact: true })
      .waitFor();
    expect((await overview()).deliveries).toHaveLength(3);
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    const skill = page.getByRole("button", {
      name: /\$inf\.inf-control:delegate/,
    });
    await composer.fill("$inf.inf-control:del");
    await skill.click();
    expect(await composer.inputValue()).toBe("$inf.inf-control:delegate ");
    await composer.fill("");
    await button("Plugins").click();
    await page.getByLabel("Search plugins").fill("Inf Control");
    await button("Details for Inf Control").click();
    const details = page.getByRole("main", {
      name: "Inf Control",
      exact: true,
    });
    await details.getByText("Interface + Server", { exact: true }).waitFor();
    await details.getByText("Interface permissions", { exact: true }).waitFor();
    await details.getByText("Server permissions", { exact: true }).waitFor();
    await details.getByText(/rpc:inf.inf-control\/overview/).waitFor();
    await details.getByText(/workspaces.create/).waitFor();
    const toggle = (action: string) =>
      page.getByRole("switch", {
        name: `${action} inf.inf-control`,
        exact: true,
      });
    await toggle("Disable").click();
    await toggle("Enable").waitFor();
    const serverEnabled = async () =>
      (await core.call("state.snapshot")).plugins.find(
        (plugin: { id: string }) => plugin.id === "inf.inf-control",
      )?.enabled;
    expect(await serverEnabled()).toBe(false);
    await button("Close plugins").click();
    await button("Agent Graph").waitFor({ state: "detached" });
    expect(await chatTasks.count()).toBe(0);
    await composer.fill("$inf.inf-control:del");
    expect(await skill.count()).toBe(0);
    await composer.fill("");
    await button("Plugins").click();
    await page.getByLabel("Search plugins").fill("Inf Control");
    await toggle("Enable").click();
    await toggle("Disable").waitFor();
    expect(await serverEnabled()).toBe(true);
    await button("Close plugins").click();
    await button("Agent Graph").waitFor();
    expect(await button("Delegate task").count()).toBe(0);
    await composer.fill("/delegate");
    await skill.waitFor();
    await composer.press("Tab");
    expect(await composer.inputValue()).toBe("$inf.inf-control:delegate ");
    expect((await overview()).deliveries).toHaveLength(3);

    // Disabling an open graph from another client drops its page and links,
    // leaving the chat widget and previous deliveries in place.
    await button("Settings").click();
    await page.getByRole("combobox", { name: "Settings section" }).click();
    await page
      .getByRole("option", { name: "Inf Control", exact: true })
      .click();
    const settings = page.getByRole("main", { name: "Settings" });
    await settings.getByRole("button", { name: "Agent Graph" }).click();
    await graph.getByRole("region", { name: "Assignment graph" }).waitFor();
    await core.call("views.enable", { id: "inf.agent-graph", enabled: false });
    await graph.waitFor({ state: "detached" });
    await settings.waitFor();
    expect(await button("Agent Graph").count()).toBe(0);
    await button("Close settings").click();
    await chatTasks.click();
    await inbox.getByText("Check spelling", { exact: true }).waitFor();
    expect(
      await inbox.getByRole("button", { name: "Agent Graph" }).count(),
    ).toBe(0);
    expect(await serverEnabled()).toBe(true);
    expect((await overview()).deliveries).toHaveLength(3);
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Inf Control screenshots", home);
  } finally {
    refreshed.resolve();
    await browser.close();
    await core.stop();
  }
}, 120000);
