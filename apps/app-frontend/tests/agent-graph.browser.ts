import { expect, test } from "bun:test";
import { isObject, type NetworkView } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import composer from "../../../plugins/chat-composer/locales/en.json";
import composerRu from "../../../plugins/chat-composer/locales/ru.json";
import copy from "../../../plugins/inf-control/fixture.ru.json";
import owners from "../../../plugins/inf-control/graph.fixture.ru.json";
import english from "../../../plugins/inf-control/locales/en.json";
import control from "../../../plugins/inf-control/locales/ru.json";
import plugins from "../../../plugins/plugins/locales/ru.json";
import settings from "../../../plugins/settings/locales/ru.json";
import catalog from "../../../plugins/slot-catalog/locales/ru.json";
import overlay from "../../../plugins/slot-overlay/locales/ru.json";
import workbench from "../../../plugins/workbench/locales/ru.json";
import {
  button,
  capture,
  composerBox,
  pair,
  selectChat,
  send,
  text,
} from "./fixtures/inf-control";

const labels = control.graph;
const launcher = (page: Page) =>
  page
    .getByRole("navigation")
    .getByRole("button", { name: labels.title, exact: true });
const diagram = (page: Page) =>
  page.getByRole("region", { name: labels.diagram });
const tasks = (page: Page) =>
  page.getByRole("button", { name: new RegExp(`^${control.tasks}`) });
const node = (page: Page, title: string) =>
  diagram(page).getByRole("button").filter({ hasText: title });
const edge = (page: Page, title: string) =>
  diagram(page).getByRole("button", {
    name: labels.both
      .replace("{{from}}", copy.original)
      .replace("{{to}}", title),
    exact: true,
  });

async function fits(page: Page) {
  const clipped = await page.evaluate(() => {
    const rail = document.querySelector(".workspace-rail");
    if (!rail || rail.scrollWidth > rail.clientWidth) return true;
    return Array.from(
      document.querySelectorAll(
        ".graph-page, .graph-canvas, .graph-node, .graph-branch, [role=dialog]",
      ),
    ).some((element) => element.scrollWidth > element.clientWidth + 1);
  });
  expect(clipped).toBe(false);
}

async function checkMarker(page: Page, problem: boolean) {
  const marker = diagram(page).locator(
    problem ? "[data-problem] svg" : "[data-live] .graph-dot",
  );
  const result = await marker.first().evaluate((element) => {
    const canvas = document.createElement("canvas").getContext("2d");
    const node = element.closest(".graph-node");
    if (!canvas || !node) throw Error("Missing status marker");
    function rgb(color: string) {
      if (!canvas) throw Error("Missing color context");
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }
    function light(color: number[]) {
      const [r, g, b] = color
        .map((value) => value / 255)
        .map((value) =>
          value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
        );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const color = rgb(getComputedStyle(element).color);
    const a = light(color),
      b = light(rgb(getComputedStyle(node).backgroundColor));
    return {
      contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
      red: color[0] > color[2],
    };
  });
  expect(result.red).toBe(problem);
  expect(result.contrast).toBeGreaterThanOrEqual(4.5);
}

function visibility(page: Page, hidden: boolean) {
  return page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: hidden,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test("Agent Graph follows a real exchange between two workers and the coordinator on both production pages", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair();
  const pc = await browser.newPage({
    locale: "ru-RU",
    colorScheme: "light",
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 850 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    colorScheme: "dark",
    reducedMotion: "reduce",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const pages = [pc, phone];
  await pc.addInitScript(() =>
    localStorage.setItem("inf.codes.theme", "light"),
  );
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await composerBox(pc).fill(copy.draft);
    await launcher(pc).click();
    await text(pc, labels.empty).waitFor();
    expect(await pc.locator("html").getAttribute("data-theme")).toBe("light");
    expect(host.stats.graph.desktop).toBe(0);
    await capture(pc, "graph-empty");
    await visibility(pc, true);
    await send(phone, copy.delegate);
    await text(phone, copy.last).waitFor();
    expect(host.stats.graph.desktop).toBe(0);
    await visibility(pc, false);
    await edge(pc, copy.design).waitFor();
    const requests = host.stats.graph.desktop;
    const changes = await diagram(pc).evaluateHandle((element) => {
      const state = { count: 0 };
      const observer = new MutationObserver(() => state.count++);
      observer.observe(element, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      return () => {
        observer.disconnect();
        return state.count;
      };
    });
    await send(phone, copy.stream);
    await text(phone, copy.streamAnswer).waitFor();
    expect(host.stats.stream.size).toBeGreaterThan(2);
    expect(host.stats.graph.desktop).toBe(requests);
    expect(await changes.evaluate((read) => read())).toBe(0);
    await tasks(phone).click();
    await phone
      .getByRole("dialog")
      .getByRole("listitem")
      .filter({ hasText: copy.question })
      .getByRole("button", { name: labels.title, exact: true })
      .tap();
    for (const page of pages) {
      await edge(page, copy.design).waitFor();
      await edge(page, copy.copy).waitFor();
      await node(page, copy.original)
        .filter({ hasText: labels.received })
        .waitFor();
      await node(page, copy.design).filter({ hasText: labels.ready }).waitFor();
      expect(await diagram(page).getByRole("button").count()).toBe(5);
      await fits(page);
      await capture(page, page === pc ? "graph-desktop" : "graph-phone-390");
    }
    for (const height of [680, 568]) {
      await phone.setViewportSize({ width: 320, height });
      await fits(phone);
      expect(
        await phone
          .locator(".graph-canvas")
          .evaluate(
            (element) => element.scrollHeight <= element.clientHeight + 1,
          ),
      ).toBe(true);
      await capture(phone, `graph-phone-320-${height}`);
    }
    await phone.setViewportSize({ width: 390, height: 844 });
    const git = await host.git("count");
    for (const page of pages) {
      const connection = edge(page, copy.design);
      if (page === pc) {
        await connection.focus();
        await page.keyboard.press("Enter");
      } else await connection.tap();
      const popup = page.getByRole("dialog");
      await popup.getByText(copy.designReport, { exact: true }).waitFor();
      const messages = popup.getByRole("listitem");
      expect(await messages.count()).toBe(4);
      const bodies = [
        copy.designPrompt,
        copy.question,
        copy.clarification,
        copy.designReport,
      ];
      const kinds = [
        labels.assignment,
        labels.reply,
        labels.followUp,
        labels.final,
      ];
      for (const [index, body] of bodies.entries()) {
        const row = await messages.nth(index).innerText();
        expect(row).toContain(body);
        expect(row).toContain(`${kinds[index]} · ${labels.ready}`);
        expect(row).toContain(
          index % 2 === 0
            ? `${copy.original} → ${copy.design}`
            : `${copy.design} → ${copy.original}`,
        );
      }
      expect(await popup.getByText(copy.copyReport).count()).toBe(0);
      expect(await popup.innerText()).not.toContain(labels.archived);
      await fits(page);
      await capture(
        page,
        page === pc ? "graph-exchange" : "graph-exchange-phone",
      );
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      await diagram(page).waitFor();
    }
    expect(await host.git("count")).toBe(git);
    expect(host.stats.sends).toBe(2);
    await node(phone, copy.original).tap();
    await phone.getByRole("dialog").getByText(copy.copyReport).waitFor();
    expect(await phone.getByRole("dialog").getByRole("listitem").count()).toBe(
      6,
    );
    await phone
      .getByRole("dialog")
      .getByRole("button", { name: control.back, exact: true })
      .tap();
    await node(pc, copy.copy).click();
    await button(pc, labels.open).click();
    await text(pc, copy.copyAnswer).waitFor();
    expect(await composerBox(pc).inputValue()).toBe("");
    await selectChat(pc, copy.original);
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    await diagram(phone).waitFor();
    await button(phone, workbench.back).tap();
    await text(phone, copy.last).waitFor();
    await phone.evaluate(() => {
      location.hash = "/settings/inf-control/tasks";
    });
    await text(phone, control.example.team).waitFor();
    await button(phone, labels.title)
      .and(phone.locator("button:not(nav button)"))
      .tap();
    await edge(phone, copy.design).waitFor();
    await phone.keyboard.press("Escape");
    await text(phone, copy.last).waitFor();
    expect(await composerBox(pc).inputValue()).toBe(copy.draft);
    expect(errors).toEqual([]);
  } catch (error) {
    for (const [index, page] of pages.entries()) {
      await capture(page, `graph-debug-${index}`);
      console.log((await page.locator("body").innerText()).slice(-600));
    }
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);

test("a numeric policy and live auto-archive keep the report visible through a manual restore", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair();
  const pc = await browser.newPage({
    locale: "ru-RU",
    viewport: { width: 1280, height: 870 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const pages = [pc, phone];
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    const snapshot = host.latest.get("desktop")?.nodes.studio.snapshot?.plugins;
    const policy = snapshot?.["inf-control"];
    if (!isObject(snapshot?.settings) || !isObject(policy))
      throw Error("Missing Inf Control policy");
    expect(policy.limit).toBe("unlimited");
    const result = await host.request("desktop", "studio", {
      plugin: "inf-control",
      action: "configure",
      payload: {
        nodeId: "studio",
        scope: snapshot.settings.scope,
        epoch: policy.epoch,
        revision: policy.revision,
        limit: 8,
      },
    });
    expect(result).toHaveProperty("Ok");
    await pc.evaluate(() => {
      location.hash = "/settings/inf-control/tasks";
    });
    const archive = pc.getByRole("switch", {
      name: new RegExp(control.autoArchive),
    });
    await archive.click();
    await pc
      .getByRole("switch", {
        checked: true,
        name: new RegExp(control.autoArchive),
      })
      .waitFor();
    await launcher(pc).click();
    await text(pc, labels.empty).waitFor();
    await send(phone, copy.delegate);
    await text(phone, copy.last).waitFor();
    await launcher(phone).tap();
    for (const page of pages) {
      for (const name of [copy.design, copy.copy])
        await node(page, name)
          .filter({ hasText: labels.archived })
          .filter({ hasText: labels.ready })
          .waitFor();
      expect(await node(page, copy.original).innerText()).not.toContain(
        labels.archived,
      );
      await fits(page);
      await node(page, copy.design).click();
      const popup = page.getByRole("dialog");
      await popup.getByText(copy.designReport, { exact: true }).waitFor();
      const report = popup.getByRole("listitem").last();
      expect(await report.innerText()).toContain(labels.final);
      expect(await report.innerText()).toContain(labels.ready);
      expect(await popup.innerText()).toContain(labels.archived);
      await capture(
        page,
        page === pc ? "graph-report-archived" : "graph-report-archived-phone",
      );
    }
    await button(phone, labels.open).tap();
    await button(phone, composerRu.restore).tap();
    await composerBox(phone).waitFor();
    const popup = pc.getByRole("dialog");
    await popup
      .getByText(labels.archived, { exact: false })
      .waitFor({ state: "hidden" });
    expect(await popup.getByRole("listitem").last().innerText()).toContain(
      labels.final,
    );
    await popup
      .getByRole("button", { name: control.back, exact: true })
      .click();
    expect(await node(pc, copy.design).innerText()).not.toContain(
      labels.archived,
    );
    expect(await node(pc, copy.copy).innerText()).toContain(labels.archived);
    expect(
      await node(pc, copy.design).evaluate(
        (el) => el === document.activeElement,
      ),
    ).toBe(true);
    await capture(pc, "graph-restored");
    expect(host.stats.sends).toBe(1);
    expect(errors).toEqual([]);
  } catch (error) {
    for (const [index, page] of pages.entries()) {
      await capture(page, `graph-restore-debug-${index}`);
      console.log((await page.locator("body").innerText()).slice(-500));
    }
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);

test("a delayed owner response cannot replace a different computer or a new selection", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair("graph");
  const phone = await browser.newPage({
    locale: "en-US",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  phone.setDefaultTimeout(7500);
  const errors: string[] = [];
  phone.on("pageerror", (error) => errors.push(error.message));
  const graph = english.graph;
  const device = phone.getByRole("combobox", { name: english.computer });
  const tree = phone.getByRole("region", { name: graph.diagram });
  const dialog = phone.getByRole("dialog");
  let gate = Promise.withResolvers<void>();
  let block = true;
  let held = Promise.withResolvers<string>();
  try {
    await host.attach(phone, "phone", "en", async (target, action) => {
      if (
        block &&
        action.plugin === "inf-control" &&
        action.action === "graph"
      ) {
        block = false;
        held.resolve(target);
        await gate.promise;
      }
    });
    await launcher(phone).tap();
    await text(phone, graph.loading).waitFor();
    const old = (await held.promise) === "studio" ? owners.studio : owners.lab;
    const next = old === owners.studio ? owners.lab : owners.studio;
    await device.click();
    await phone.getByRole("option", { name: next, exact: true }).click();
    await tree.waitFor();
    expect(await device.innerText()).toContain(next);
    await tree.locator(".graph-node").first().tap();
    await dialog
      .getByText(`${next} · ${owners.message} 133`, { exact: true })
      .waitFor();
    gate.resolve();
    await dialog.getByRole("button", { name: english.older }).tap();
    await dialog
      .getByText(`${next} · ${owners.message} 120`, { exact: true })
      .waitFor();
    expect(await dialog.innerText()).not.toContain(old);
    await dialog.getByRole("button", { name: english.back }).tap();
    gate = Promise.withResolvers<void>();
    held = Promise.withResolvers<string>();
    block = true;
    await tree.locator(".graph-node").first().tap();
    await text(phone, graph.loadingMessages).waitFor();
    await held.promise;
    await dialog.getByRole("button", { name: english.back }).tap();
    const name = "W".repeat(240);
    const count = host.stats.graph.phone;
    expect(
      await host.request("desktop", next === owners.lab ? "lab" : "studio", {
        plugin: "chats",
        action: "rename",
        payload: { id: "3".padStart(32, "0"), title: name },
      }),
    ).toHaveProperty("Ok");
    const long = tree.locator(".graph-node").filter({ hasText: name });
    await long.waitFor();
    expect(host.stats.graph.phone).toBe(count);
    await long.tap();
    await dialog.getByRole("heading", { name, exact: true }).waitFor();
    await fits(phone);
    await dialog.getByRole("button", { name: english.back }).tap();
    await tree.locator(".graph-branch .graph-node").nth(3).tap();
    await dialog
      .getByText(`${next} · ${owners.message} 132`, { exact: true })
      .waitFor();
    gate.resolve();
    await fits(phone);
    await capture(phone, "graph-archive-en");
    expect(await dialog.innerText()).toContain(graph.archived);
    expect(await dialog.innerText()).toContain(graph.ready);
    expect(await dialog.innerText()).not.toContain(graph.final);
    expect(await dialog.getByRole("listitem").count()).toBe(1);
    await dialog.getByRole("button", { name: graph.open, exact: true }).tap();
    await text(phone, composer.archived).waitFor();
    expect(host.stats.sends).toBe(0);
    expect(errors).toEqual([]);
  } catch (error) {
    await capture(phone, "graph-late-debug");
    console.log((await phone.locator("body").innerText()).slice(-500));
    throw error;
  } finally {
    gate.resolve();
    await host.close();
    await browser.close();
  }
}, 90000);

const computer = (page: Page) =>
  page.getByRole("combobox", { name: control.computer });
const chain = (page: Page) =>
  page.getByRole("combobox", { name: labels.chain });
const worker = (page: Page, index: number) =>
  diagram(page).locator(".graph-branch .graph-node").nth(index);
const selectedComputer = async (page: Page, name: string) => {
  if ((await computer(page).innerText()).includes(name)) return;
  await computer(page).click();
  await page.getByRole("option", { name, exact: true }).click();
};

async function olderOwner(phone: Page, original: NetworkView) {
  // Keep the new client and its other computer. Only the selected owner
  // advertises the previous Inf Control manifest without a graph method.
  const legacy = structuredClone(original);
  const catalog = legacy.nodes.lab.snapshot?.plugins.plugins;
  const entry = isObject(catalog) ? catalog["inf-control"] : undefined;
  const manifest = isObject(entry) ? entry.manifest : undefined;
  if (!isObject(manifest) || !Array.isArray(manifest.methods))
    throw Error("No owner manifest");
  manifest.methods = manifest.methods.filter((method) => method !== "graph");
  const publish = (view: NetworkView) =>
    phone.evaluate(
      (raw) => window.__infReceive?.({ type: "view", view: JSON.parse(raw) }),
      JSON.stringify(view),
    );
  await publish(legacy);
  await text(phone, labels.update).waitFor();
  expect(await diagram(phone).count()).toBe(0);
  await fits(phone);
  await capture(phone, "graph-older-owner");
  await publish(original);
  await diagram(phone).waitFor();
}

test("two owners with matching IDs keep five branches, archives and long histories separate", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair("graph");
  const pc = await browser.newPage({
    locale: "ru-RU",
    viewport: { width: 1366, height: 850 },
  });
  await pc.addInitScript(() =>
    localStorage.setItem("inf.codes.theme", "light"),
  );
  const phone = await browser.newPage({
    locale: "ru-RU",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 320, height: 568 },
    reducedMotion: "reduce",
  });
  const pages = [pc, phone];
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      await launcher(page).focus();
      await page.keyboard.press("Enter");
      await selectedComputer(page, owners.studio);
      await node(page, owners.long).waitFor();
      expect(await diagram(page).locator(".graph-branch").count()).toBe(5);
      await node(page, owners.archived)
        .filter({ hasText: labels.archived })
        .filter({ hasText: labels.ready })
        .waitFor();
      await node(page, owners.distinct)
        .filter({ hasText: control.status.failed })
        .waitFor();
      expect(await worker(page, 0).innerText()).not.toBe(
        await worker(page, 1).innerText(),
      );
      expect(await diagram(page).locator('[data-return="true"]').count()).toBe(
        1,
      );
      expect(
        await diagram(page)
          .locator(".graph-edge")
          .evaluateAll((items) =>
            items.every((element) => {
              const { height, width } = element.getBoundingClientRect();
              return height >= 44 && width >= 44;
            }),
          ),
      ).toBe(true);
      await fits(page);
      if (page === pc) {
        expect(
          await page
            .locator(".graph-canvas")
            .evaluate(
              (element) => element.scrollHeight <= element.clientHeight + 1,
            ),
        ).toBe(true);
      }
      await capture(
        page,
        page === pc ? "graph-five-desktop" : "graph-five-320",
      );
      const popup = page.getByRole("dialog");
      const problem = diagram(page).getByRole("button", {
        name: new RegExp(`${owners.distinct}.*${control.status.failed}`),
      });
      await problem.focus();
      await checkMarker(page, true);
      await capture(
        page,
        page === pc ? "graph-failure-desktop" : "graph-failure-320",
      );
      const position = await page
        .locator(".graph-canvas")
        .evaluate((element) => element.scrollTop);
      await page.keyboard.press("Enter");
      await popup
        .getByRole("listitem")
        .filter({ hasText: control.status.failed })
        .waitFor();
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      expect(
        await page
          .locator(".graph-canvas")
          .evaluate((element) => element.scrollTop),
      ).toBe(position);
      expect(
        await worker(page, 4).evaluate((el) => document.activeElement === el),
      ).toBe(true);
      await chain(page).press("Enter");
      const options = page.getByRole("option");
      await options.nth(24).waitFor();
      expect(new Set(await options.allInnerTexts()).size).toBe(25);
      await page.locator('[data-slot="select-content"]:focus-within').waitFor();
      await page.keyboard.press("End");
      await page
        .getByRole("option", { name: labels.earlier })
        .and(page.locator(":focus"))
        .waitFor();
      await page.keyboard.press("Enter");
      await node(page, owners.history).waitFor();
      await chain(page).and(page.locator(":focus")).waitFor();
      await chain(page).click();
      await page.getByRole("option", { name: labels.later }).click();
      await node(page, owners.long).waitFor();
      await worker(page, 0).click();
      const rows = popup.getByRole("listitem");
      const line = (name: string, index: number) =>
        `${name} · ${owners.message} ${index}`;
      await rows
        .last()
        .filter({ hasText: line(owners.studio, 128) })
        .waitFor();
      expect(await rows.count()).toBe(12);
      expect(await rows.first().innerText()).toContain(
        line(owners.studio, 117),
      );
      expect(await rows.first().innerText()).toContain("000001");
      expect(await rows.nth(1).innerText()).toContain("000002");
      await popup.getByRole("button", { name: control.older }).focus();
      await page.keyboard.press("Enter");
      await rows
        .last()
        .filter({ hasText: line(owners.studio, 116) })
        .waitFor();
      if (page === pc)
        expect(
          await popup
            .getByRole("button", { name: control.older })
            .evaluate((el) => el === document.activeElement),
        ).toBe(true);
      expect(await rows.first().innerText()).toContain(
        line(owners.studio, 105),
      );
      await fits(page);
      await capture(
        page,
        page === pc ? "graph-long-desktop" : "graph-long-320",
      );
      await popup.getByRole("button", { name: control.newer }).click();
      await rows
        .last()
        .filter({ hasText: line(owners.studio, 128) })
        .waitFor();
      await popup.getByRole("button", { name: control.back }).click();
      await selectedComputer(page, owners.lab);
      await worker(page, 0).click();
      await rows
        .last()
        .filter({ hasText: line(owners.lab, 128) })
        .waitFor();
      expect(await popup.innerText()).not.toContain(owners.studio);
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
    }
    const original = host.latest.get("phone");
    if (!original) throw Error("Missing phone view");
    const count = host.stats.graph.phone;
    await olderOwner(phone, original);
    expect(host.stats.graph.phone).toBe(count + 1);
    expect(host.stats.sends).toBe(0);
    expect(errors).toEqual([]);
  } catch (error) {
    for (const [index, page] of pages.entries()) {
      await capture(page, `graph-owners-debug-${index}`);
      console.log((await page.locator("body").innerText()).slice(-500));
    }
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);

function scenario(titles: string[], messages: string[] = []) {
  const commands = titles.map((title, i) => ({
    action: "start",
    title,
    message: messages[i] ?? copy.verify,
  }));
  return `test:${JSON.stringify({ commands })}`;
}

test("active assignments take priority over newer chains, including after a dropped relay reply", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const host = pair();
  const pc = await browser.newPage({
    locale: "ru-RU",
    viewport: { width: 1280, height: 870 },
  });
  const phone = await browser.newPage({
    locale: "ru-RU",
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const pages = [pc, phone];
  await pc.addInitScript(() =>
    localStorage.setItem("inf.codes.theme", "light"),
  );
  const errors: string[] = [];
  for (const page of pages) {
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(error.message));
  }
  try {
    await Promise.all([
      host.attach(pc, "desktop"),
      host.attach(phone, "phone"),
    ]);
    for (const page of pages) {
      await selectChat(page, copy.original);
      await text(page, copy.initialAnswer).waitFor();
    }
    await send(
      pc,
      scenario(
        [copy.waitingTitle, copy.design],
        [copy.waitingMessage, "report layout"],
      ),
    );
    await text(pc, "Received done layout").waitFor();
    await tasks(phone).click();
    await phone
      .getByRole("dialog")
      .getByRole("listitem")
      .filter({ hasText: copy.waitingMessage })
      .getByRole("button", { name: labels.title, exact: true })
      .tap();
    await launcher(pc).click();
    for (const page of pages) {
      await node(page, copy.waitingTitle)
        .filter({ hasText: labels.active })
        .waitFor();
      await node(page, copy.original)
        .filter({ hasText: labels.received })
        .waitFor();
      await edge(page, copy.design).waitFor();
      expect(await diagram(page).locator('[data-return="false"]').count()).toBe(
        1,
      );
      await checkMarker(page, false);
      expect(
        await page.getByRole("combobox", { name: labels.chain }).innerText(),
      ).not.toContain(copy.waitingTitle);
      await fits(page);
      await capture(
        page,
        page === pc ? "graph-active-desktop" : "graph-active-phone",
      );
    }
    await host.link("hold");
    await node(phone, copy.design).tap();
    await text(phone, labels.loadingMessages).waitFor();
    await host.link("drop");
    await text(phone, labels.offline).waitFor();
    await phone.getByRole("dialog").waitFor({ state: "hidden" });
    await capture(phone, "graph-offline");
    await host.link("resume");
    await node(phone, copy.waitingTitle)
      .filter({ hasText: labels.active })
      .waitFor();
    await edge(phone, copy.design).tap();
    const replies = phone.getByRole("dialog");
    await replies.getByText("done layout", { exact: true }).waitFor();
    const before = host.stats.graph.phone;
    await button(pc, workbench.back).click();
    await send(pc, scenario([copy.copy, copy.branchTitle, copy.independent]));
    await text(pc, copy.independent).waitFor();
    await selectChat(pc, copy.independent);
    await text(pc, copy.verified).waitFor();
    await replies.getByText("done layout", { exact: true }).waitFor();
    expect(host.stats.graph.phone).toBeGreaterThan(before);
    expect(await replies.getByRole("listitem").count()).toBe(2);
    await replies
      .getByRole("button", { name: control.back, exact: true })
      .tap();
    await launcher(pc).click();
    for (const page of pages) {
      await node(page, copy.waitingTitle)
        .filter({ hasText: labels.active })
        .waitFor();
      await page.getByRole("combobox", { name: labels.chain }).click();
      const options = page.getByRole("option");
      await options.nth(1).waitFor();
      expect(new Set(await options.allInnerTexts()).size).toBe(2);
      await options.nth(1).click();
      await node(page, copy.independent).waitFor();
      expect(await diagram(page).locator(".graph-branch").count()).toBe(3);
      await fits(page);
      await capture(
        page,
        page === pc ? "graph-three-desktop" : "graph-three-phone",
      );
    }
    for (const id of ["slot-overlay", "slot-catalog"]) {
      expect(
        await host.request("desktop", "studio", {
          plugin: "plugins",
          action: "enable",
          payload: { id },
        }),
      ).toHaveProperty("Ok");
    }
    for (const width of [320, 390]) {
      await phone.setViewportSize({ width, height: 680 });
      for (const name of [
        settings.title,
        plugins.title,
        catalog.title,
        overlay.title,
        labels.title,
      ]) {
        const action = phone
          .getByRole("navigation")
          .getByRole("button", { name, exact: true });
        await action.focus();
        expect(
          await action.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.left >= 0 &&
              box.right <= window.innerWidth &&
              document.activeElement === el
            );
          }),
        ).toBe(true);
      }
      await fits(phone);
      await capture(phone, `graph-nav-${width}`);
    }
    expect(
      await host.request("desktop", "studio", {
        plugin: "plugins",
        action: "disable",
        payload: { id: "inf-control" },
      }),
    ).toHaveProperty("Ok");
    for (const page of pages) {
      await launcher(page).waitFor({ state: "detached" });
      expect(await diagram(page).count()).toBe(0);
    }
    const disabled = { ...host.stats.graph };
    expect(
      await host.request("desktop", "studio", {
        plugin: "plugins",
        action: "enable",
        payload: { id: "inf-control" },
      }),
    ).toHaveProperty("Ok");
    for (const page of pages) await launcher(page).waitFor();
    expect(host.stats.graph).toEqual(disabled);
    await launcher(pc).click();
    await diagram(pc).waitFor();
    expect(await pc.locator(".graph-page").innerText()).toContain(
      control.closed,
    );
    expect(await diagram(pc).locator("[data-live]").count()).toBe(0);
    expect(errors).toEqual([]);
  } catch (error) {
    for (const [index, page] of pages.entries()) {
      await capture(page, `graph-active-debug-${index}`);
      console.log((await page.locator("body").innerText()).slice(-400));
    }
    throw error;
  } finally {
    await host.close();
    await browser.close();
  }
}, 90000);
