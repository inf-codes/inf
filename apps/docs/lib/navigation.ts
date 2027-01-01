import type { Folder, Item, Root } from "fumadocs-core/page-tree";

// app/meta.json owns the product guides without changing their public paths.
// The order of tutorial/meta.json drives the index, sidebar and step links.
export function navigation(tree: Root, url: string) {
  const folders = tree.children.filter(
    (node): node is Folder => node.type === "folder",
  );
  const app = folders.find((node) => node.root);
  const tutorial = folders.find((node) =>
    node.children.some(
      (child) => child.type === "page" && child.url.endsWith("/quickstart"),
    ),
  );
  if (!app || !tutorial) throw new Error("Missing app or tutorial navigation");

  const isApp = app.children.some(
    (node) => node.type === "page" && node.url === url,
  );
  const steps = tutorial.children.filter(
    (node): node is Item => node.type === "page",
  );
  const current = steps.findIndex((step) => step.url === url);
  const children = isApp
    ? app.children
    : tree.children
        .filter((node) => node !== app)
        .map((node) =>
          node === tutorial
            ? {
                ...tutorial,
                defaultOpen: current >= 0 || url === "/" || url === "/en",
                children: steps.map((step, index) => ({
                  ...step,
                  name: `${index + 1}. ${step.name}`,
                })),
              }
            : node,
        );
  return {
    isApp,
    tree: { ...tree, children },
    steps,
    current,
    title: tutorial.name,
  };
}
