import { useLayoutEffect, useState } from "react";
import { localeTag } from "../i18n";
import type { Client, Registry, Selection, View, ViewManifest } from "../index";
import { pageSlot } from "../page-definitions";
import { channel } from "./channel";
import {
  check,
  projectContext,
  projectState,
  type RecordValue,
  record,
  validParams,
  validSlot,
} from "./policy";
import { pluginIcon, Surface, type SurfaceEvent } from "./surface";

interface Mount {
  name: string;
  context: RecordValue;
  update(tree: unknown[]): void;
  serialized?: string;
}
interface Options {
  client: Client;
  registry: Registry;
  manifest: ViewManifest;
  digest: string;
  revision: number;
  source: { js: string; css: string };
  signal: AbortSignal;
  onFailure(): void;
}
export interface ActiveWorker {
  digest: string;
  confirm(revision: number): void;
  stop(): void;
}

function local(owner: string, value: unknown) {
  check(typeof value === "string" && value.startsWith(`${owner}/`));
  const part = value.slice(owner.length + 1);
  check(/^[\w.-]{1,96}$/.test(part));
  return part;
}

function items(value: unknown): unknown[] {
  check(Array.isArray(value) && value.length <= 32);
  return value;
}

// A fresh channel per plugin, version and selected computer. There is no
// window message dispatcher and the guest cannot choose its identity.
export function startIsolated(options: Options): Promise<ActiveWorker> {
  const { client, registry, manifest, digest, source, signal, onFailure } =
    options;
  const { id: owner } = manifest;
  let approvedRevision = options.revision;
  const grants = new Set(manifest.permissions);
  const declared = new Set(manifest.requires.slots);
  const registered = new Set<string>();
  const { state, selected } = client.getSnapshot();
  check(state && !signal.aborted);
  const node = state.identity.nodeId;
  const history = registry.historyFor(
    `${selected === null ? "local" : "remote"}:${node}`,
  );
  const pages = new Map<string, string>();
  const areas = new Set<string>();
  const privateAreas = new Set<string>();
  const mounts = new Map<number, Mount>();
  const subscriptions: (() => void)[] = [];
  let active = true;
  let ready = false;
  let next = 0;
  let requests = 0;
  let recent = 0;
  let gesture = 0;
  let lastData = "";
  let lastHeartbeat = performance.now();

  return new Promise((resolve, reject) => {
    const port = channel(source.js, receive, fail);
    const timeout = setTimeout(fail, 7000);
    const ping = setInterval(() => {
      if (document.hidden) {
        lastHeartbeat = performance.now();
        return;
      }
      if (performance.now() - lastHeartbeat > 15000) return fail();
      port.send({ type: "ping" });
    }, 4000);

    function stop() {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      clearInterval(ping);
      signal.removeEventListener("abort", stop);
      port.close();
      for (const key of ["rightPanel", "bottomPanel"]) {
        for (const { context } of mounts.values()) {
          const panel = context[key];
          if (
            record(panel) &&
            panel.active === owner &&
            typeof panel.show === "function"
          ) {
            panel.show();
            break;
          }
        }
      }
      mounts.clear();
      for (const unsubscribe of subscriptions) unsubscribe();
      if (!ready)
        reject(
          Error(
            `Could not start isolated plugin ${owner}. Check its UI and declared slots.`,
          ),
        );
    }
    function fail() {
      if (!active) return;
      stop();
      if (ready) onFailure();
    }
    function current() {
      const connection = client.getSnapshot();
      return (
        active &&
        !connection.error &&
        connection.selected === selected &&
        connection.state?.identity.nodeId === node
      );
    }
    // A snapshot can arrive before views.list confirms which grants survived
    // an update. Do not send new data under the previous permissions.
    function authorized() {
      return (
        current() &&
        (client.getSnapshot().state?.viewsRevision ?? 0) <= approvedRevision
      );
    }
    function publish() {
      if (!authorized()) return;
      const snapshot = client.getSnapshot().state;
      if (!snapshot) return;
      const panels: RecordValue = Object.create(null);
      for (const name of areas) {
        const panel = history.get(name);
        const activeId = panel.routes.at(-1)?.page;
        const own = ({ page }: { page: string }) => pages.get(page) === name;
        panels[name] = {
          available: [...pages.keys()].filter((page) =>
            history.canOpen(name, page),
          ),
          items: panel.items.filter(own).map((item) => ({
            ...item,
            label: registry.language.menuLabel(item.id, item.label),
          })),
          routes: panel.routes.filter(own),
          mounted: panel.mounted.filter(own),
          activeId:
            activeId && pages.get(activeId) === name ? activeId : undefined,
        };
      }
      const data = {
        type: "state",
        locale: registry.language.snapshot().locale,
        panels,
        state: projectState(snapshot, grants),
      };
      const serialized = JSON.stringify(data);
      if (lastData === serialized) return;
      lastData = serialized;
      port.send(data);
    }
    function publishMount(id: number, mount: Mount) {
      if (!authorized()) return;
      const { name, context } = mount;
      const props = projectContext(name, context, grants, owner);
      const serialized = JSON.stringify(props);
      if (mount.serialized === serialized) return;
      mount.serialized = serialized;
      port.send({ type: "mount", id, name, props });
    }
    function confirm(revision: number) {
      if (approvedRevision === revision) return;
      approvedRevision = revision;
      publish();
      for (const [id, mount] of mounts) publishMount(id, mount);
    }
    function contribution(name: string, area?: string) {
      return function IsolatedView(props: object) {
        const context = props as RecordValue;
        const [id] = useState(() => ++next);
        const [tree, update] = useState<unknown[]>([]);
        useLayoutEffect(() => {
          if (!current()) return;
          mounts.set(id, { name, context: {}, update });
          return () => {
            mounts.delete(id);
            port.send({ type: "unmount", id });
          };
        }, [id]);
        useLayoutEffect(() => {
          const mount = mounts.get(id);
          if (!mount || !current()) return;
          mount.context = context;
          publishMount(id, mount);
        });
        function dispatch(key: string, event: SurfaceEvent) {
          if (!authorized()) return;

          if (
            event.isTrusted &&
            ["click", "keydown", "change"].includes(event.type)
          ) {
            recent = performance.now() + 1200;
            gesture = id;
          }
          port.send({ type: "event", id, key, event });
        }
        const close = () => {
          if (!area) return;
          const { routes } = history.get(area);
          if (routes.at(-1)?.page.startsWith(`${owner}/`))
            history.set(area, routes.slice(0, -1));
        };
        const panel =
          name === "workbench.right/v1"
            ? (props as Selection).rightPanel
            : undefined;
        if (name === "workbench.right/v1" && panel?.active !== owner)
          return null;
        if (
          name === "workbench.panel.bottom/v1" &&
          (props as Selection).bottomPanel?.active !== owner
        )
          return null;
        return (
          <Surface
            owner={owner}
            icon={manifest.icon}
            panel={panel}
            name={name}
            area={area}
            css={source.css}
            tree={tree}
            dispatch={dispatch}
            fail={fail}
            close={close}
          />
        );
      };
    }

    function setup(message: RecordValue): View {
      return (ui) => {
        for (const area of items(message.areas)) {
          check(validSlot(area) && area.startsWith(`${owner}.`));
          ui.navigation.defineArea(area);
          areas.add(area);
          privateAreas.add(area);
        }
        for (const page of items(message.pages)) {
          check(
            record(page) &&
              validSlot(page.area) &&
              (declared.has(page.area) || areas.has(page.area)),
          );
          const id = local(owner, page.id);
          const area = page.area;
          const full = ui.pages.register({
            id,
            area,
            localOnly: page.localOnly === true,
            keepMounted: page.keepMounted === true,
            validate: page.params === true ? validParams : undefined,
            render: contribution(pageSlot(`${owner}/${id}`), area),
          });
          pages.set(full, area);
          areas.add(area);
        }
        const menu = new Set<string>();
        for (const item of items(message.items)) {
          check(
            record(item) &&
              typeof item.area === "string" &&
              typeof item.page === "string" &&
              pages.get(item.page) === item.area &&
              typeof item.label === "string" &&
              item.label.trim() &&
              item.label.length <= 80,
          );
          const id = local(owner, item.id);
          menu.add("navigation." + id);
          ui.navigation.add(item.area, {
            id,
            label: item.label,
            page: item.page,
            group:
              typeof item.group === "string"
                ? item.group.slice(0, 80)
                : undefined,
            order:
              typeof item.order === "number" && Number.isFinite(item.order)
                ? Math.max(0, item.order)
                : undefined,
            icon: pluginIcon(manifest.icon),
          });
        }
        if (message.locales !== undefined) {
          check(record(message.locales));
          const catalog: Record<string, Record<string, string>> = Object.create(
            null,
          );
          for (const [tag, labels] of Object.entries(message.locales)) {
            check(localeTag(tag) === tag && record(labels));
            const messages: Record<string, string> = Object.create(null);
            for (const [key, label] of Object.entries(labels)) {
              check(
                menu.has(key) &&
                  typeof label === "string" &&
                  label.trim() &&
                  label.length <= 80,
              );
              messages[key] = label;
            }
            catalog[tag] = messages;
          }
          ui.i18n.register(catalog);
        }
        for (const slot of items(message.slots)) {
          check(validSlot(slot) && declared.has(slot));
          ui.slots.add(slot, contribution(slot));
          registered.add(slot);
        }
      };
    }

    function navigate({ area, action, page, params }: RecordValue) {
      check(typeof area === "string" && areas.has(area));
      const { routes } = history.get(area);
      const top = routes.at(-1);
      const owned = top && pages.get(top.page) === area;
      // No page can steal focus on registration or dismiss another plugin.
      if (action === "open") {
        check(
          typeof page === "string" &&
            pages.get(page) === area &&
            validParams(params),
        );
        if (
          !history.canOpen(area, page) ||
          (!owned && !privateAreas.has(area) && performance.now() > recent)
        )
          return;
        history.open(area, page, params);
      } else if (owned && (action === "back" || action === "clear")) {
        history.set(
          area,
          action === "back"
            ? routes.slice(0, -1)
            : routes.filter((r) => !pages.has(r.page)),
        );
      }
    }

    function action({ id, name, value }: RecordValue) {
      if (!authorized() || id !== gesture || performance.now() > recent) return;
      const mount = mounts.get(gesture);
      const ctx = mount?.context;
      if (!ctx) return;
      gesture = 0;
      if (
        name === "dismiss" &&
        mount.name === "chat.selection.actions/v1" &&
        typeof ctx.dismiss === "function"
      )
        ctx.dismiss();
      if (name === "openSidebar" && typeof ctx.openSidebar === "function")
        ctx.openSidebar();
      if (
        name === "openChat" &&
        grants.has("chats.read") &&
        typeof value === "string" &&
        client.getSnapshot().state?.chats.some((chat) => chat.id === value) &&
        typeof ctx.openChat === "function"
      )
        ctx.openChat(value);
      if (
        name === "insertText" &&
        grants.has("composer.insertText") &&
        typeof value === "string" &&
        value.length <= 8192 &&
        typeof ctx.insertText === "function"
      )
        ctx.insertText(value);
      if (name === "panel" || name === "bottomPanel") {
        const bottom = name === "bottomPanel";
        const panel = bottom ? ctx.bottomPanel : ctx.rightPanel;
        if (
          registered.has(
            bottom ? "workbench.panel.bottom/v1" : "workbench.right/v1",
          ) &&
          record(panel) &&
          typeof panel.show === "function" &&
          (value === owner || (value === undefined && panel.active === owner))
        )
          panel.show(value);
      }
    }

    function rpc({ request, method, params }: RecordValue) {
      check(
        Number.isSafeInteger(request) &&
          typeof method === "string" &&
          record(params),
      );
      if (
        !authorized() ||
        !manifest.unified ||
        !grants.has(`rpc:${owner}/${method}`) ||
        requests >= 8
      ) {
        port.send({ type: "reply", request, error: "Permission denied" });
        return;
      }
      requests++;
      void client
        .call("views.call", { id: owner, digest, method, params })
        .then((result) => {
          if (!authorized()) throw Error("Permissions changed");
          port.send({ type: "reply", request, result });
        })
        .catch(() => {
          if (current())
            port.send({ type: "reply", request, error: "Plugin call failed" });
        })
        .finally(() => {
          requests--;
        });
    }

    function receive(message: unknown) {
      if (!current()) return stop();
      check(record(message));
      if (message.type === "pong") {
        lastHeartbeat = performance.now();
        return;
      }
      if (!ready) {
        check(message.type === "ready");
        const undo = registry.register(owner, setup(message));
        subscriptions.push(
          client.subscribe(publish),
          history.subscribe(publish),
          registry.language.subscribe(publish),
          undo,
        );
        publish();
        ready = true;
        clearTimeout(timeout);
        resolve({ stop, digest, confirm });
        return;
      }
      switch (message.type) {
        case "tree": {
          check(typeof message.id === "number" && Array.isArray(message.tree));
          mounts.get(message.id)?.update(message.tree);
          break;
        }
        case "navigate":
          if (authorized()) navigate(message);
          break;
        case "action":
          action(message);
          break;
        case "rpc":
          rpc(message);
          break;
        default:
          fail();
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    port.send({ type: "init", id: owner });
  });
}
