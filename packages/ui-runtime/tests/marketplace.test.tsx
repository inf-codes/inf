import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type Catalog,
  entries,
  initial,
  search,
} from "../../../plugins/marketplace/catalog";
import { Collection, Details } from "../../../plugins/marketplace/presentation";
import { localizedScreens } from "../../../plugins/marketplace/previews";

const link = {
  id: "fixture.reader",
  repository: "https://github.com/fixture/reader",
};
const offer: Catalog["plugins"][number] = {
  id: link.id,
  source: "community",
  version: "2.0.0",
  permissions: ["chats.read"],
  name: "Chat reader",
  description: "Reads selected chats",
  installed: null,
  publisher: "fixture",
  enabled: false,
  repository: "https://github.com/fixture/release",
};
const controls = { busy: false, change() {}, open() {} };

test("one package card shows both sets of permissions for updates and rollback", () => {
  const view = {
    id: "studio.panel",
    name: "Panel",
    version: "1.1.0",
    unified: true,
    required: false,
    enabled: true,
    permissions: ["rpc:studio.panel/show"],
    serverPermissions: ["db.own"],
    requires: { uiApi: "^1.0.0", slots: [] },
  };
  const all = entries(
    [
      {
        ...view,
        candidate: {
          ...view,
          version: "1.2.0",
          permissions: ["rpc:studio.panel/new"],
          serverPermissions: ["chats.read"],
        },
        rollback: {
          version: "1.0.0",
          permissions: ["rpc:studio.panel/old"],
          serverPermissions: ["projects.read"],
        },
      },
    ],
    [{ ...view, permissions: view.serverPermissions }],
  );
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({
    kind: "Interface + Server",
    version: "1.1.0",
    title: "Panel",
  });
  const html = renderToStaticMarkup(
    <Details
      entry={all[0]}
      related={[]}
      controls={controls}
      backToList={() => {}}
      category={() => {}}
    />,
  );
  expect(html.match(/role="switch"/g)).toHaveLength(1);
  for (const grant of [
    ...view.permissions,
    ...view.serverPermissions,
    "rpc:studio.panel/new",
    "chats.read",
    "rpc:studio.panel/old",
    "projects.read",
  ])
    expect(html).toContain(grant);
});

test("active manifests drive presentation and search for both UI and server plugins", () => {
  const display = {
    name: "Custom name",
    author: "Another author",
    category: "Custom",
    description: "A new description",
    usage: "Click here.",
    icon: "ph:gear",
    keywords: ["unique-search-key"],
    version: "2.0.0",
    permissions: [],
  };
  const all = entries(
    [
      {
        ...display,
        id: "inf.chat-assist",
        enabled: true,
        required: false,
        requires: { uiApi: "^1.0.0", slots: [] },
        restore: undefined,
        candidate: undefined,
      },
    ],
    [{ ...display, id: "inf.projects", readme: "README.md" }],
  );
  expect(all.map((item) => item.kind)).toEqual(["Interface", "Server"]);
  for (const item of all)
    expect(item).toMatchObject({
      title: display.name,
      publisher: display.author,
      description: display.description,
      source: "Built-in",
      category: display.category,
      usage: display.usage,
      icon: display.icon,
    });
  expect(all[1].readme).toBe(
    "https://github.com/inf-codes/inf/blob/main/plugins/projects/README.md",
  );
  expect(search(all, { ...initial, query: "unique-search-key" })).toEqual([
    ["Custom", all],
  ]);
});

test("a repository listing renders the declared details but cannot become an install offer", () => {
  const base = "https://raw.githubusercontent.com/fixture/reader/HEAD/";
  const fields = {
    name: "Quick reader",
    description: "Search my chats",
    author: "Me",
    version: "1.1.0",
    permissions: ["chats.read"],
    usage: "Open Search",
    icon: base + "icon.svg",
    screenshots: { en: [base + "preview.webp"], ru: [base + "ru.webp"] },
    readme: link.repository + "/blob/HEAD/README.md",
  };
  const [entry] = entries(
    [],
    [],
    undefined,
    [link],
    new Map([[link.id, fields]]),
  );
  expect(entry.kind).toBe("Repository");
  expect(entry.offer).toBeUndefined();
  expect(localizedScreens(entry.screenshots, "ru-RU")).toEqual(
    fields.screenshots.ru,
  );
  expect(localizedScreens(entry.screenshots, "es")).toEqual(
    fields.screenshots.en,
  );
  const html = renderToStaticMarkup(
    <Details
      entry={entry}
      related={[]}
      controls={controls}
      backToList={() => {}}
      category={() => {}}
    />,
  );
  for (const field of [
    fields.name,
    fields.description,
    fields.author,
    fields.version,
    fields.usage,
    fields.permissions[0],
    fields.readme,
    fields.icon,
    fields.screenshots.en[0],
  ])
    expect(html).toContain(field);
  expect(html).not.toMatch(/Install|role="switch"/);
});

test("an isolated folder does not inherit repository metadata by ID", () => {
  const [entry] = entries(
    [
      {
        id: link.id,
        version: "1.0.0",
        permissions: [],
        enabled: true,
        required: false,
        isolated: true,
        installed: true,
        requires: { uiApi: "^1.0.0", slots: [] },
      },
    ],
    [],
    undefined,
    [link],
    new Map([[link.id, { name: "Different publisher", icon: "ph:plug" }]]),
  );
  expect(entry.repository).toBeUndefined();
  expect(entry.title).toBe(link.id);
  expect(entry.source).toBe("Local");
  expect(entry.icon).toBeUndefined();
});

test("a repository entry has a source link and no invented package or actions", () => {
  const results = entries([], [], undefined, [link]);
  expect(results).toHaveLength(1);
  const [entry] = results;
  expect(entry.kind).toBe("Repository");
  expect(entry.version).toBeUndefined();
  expect(entry.permissions).toBeUndefined();
  expect(entry.publisher).toBeUndefined();
  expect(search(results, { ...initial, installed: true })).toHaveLength(0);
  expect(search(results, { ...initial, query: "fixture reader" })).toHaveLength(
    1,
  );
  const card = renderToStaticMarkup(
    <Collection
      items={results}
      label="Community"
      controls={controls}
      compact={false}
    />,
  );
  const details = renderToStaticMarkup(
    <Details
      entry={entry}
      related={[]}
      controls={controls}
      backToList={() => {}}
      category={() => {}}
    />,
  );
  for (const html of [card, details]) {
    expect(html).toContain(`href="${link.repository}"`);
    expect(html).toContain(link.id);
    expect(html).not.toMatch(
      /Install|Version|Permissions|Capabilities|No permissions|role="switch"/,
    );
  }
});

test("installed packages and Core offers retain their own metadata and precede matching links", () => {
  const [installed] = entries(
    [],
    [
      {
        id: link.id,
        version: "1.2.3",
        permissions: ["turns.read"],
        enabled: false,
        required: false,
      },
    ],
    undefined,
    [link],
  );
  expect(installed).toMatchObject({
    kind: "Server",
    installed: true,
    repository: link.repository,
    version: "1.2.3",
    permissions: ["turns.read"],
    enabled: false,
  });
  const combined = entries([], [], { revision: 2, plugins: [offer] }, [link]);
  expect(combined).toHaveLength(1);
  expect(combined[0]).toMatchObject({
    kind: "Server",
    repository: offer.repository,
    offer,
    title: offer.name,
    permissions: offer.permissions,
  });
});

test("bundled repository links lead to the corresponding official source directory", () => {
  const [server] = entries(
    [],
    [{ id: "inf.projects", version: "1.0.0", permissions: [] }],
  );
  expect(server.repository).toBe(
    "https://github.com/inf-codes/inf/tree/main/plugins/projects",
  );
  expect(
    entries([], [], undefined, [
      { ...link, repository: "javascript:alert(1)" },
    ]),
  ).toHaveLength(0);
});
