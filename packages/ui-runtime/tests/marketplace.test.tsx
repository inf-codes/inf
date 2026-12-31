/// <reference path="../../../plugins/marketplace/assets.d.ts" />
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type Catalog,
  entries,
  initial,
  search,
} from "../../../plugins/marketplace/catalog";
import { Collection, Details } from "../../../plugins/marketplace/presentation";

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
