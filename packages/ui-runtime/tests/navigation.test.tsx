import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type Area,
  Client,
  defineView,
  PageOutlet,
  Registry,
  Runtime,
  useArea,
} from "../src";

test("retained pages stay out of Back history and are discarded on disable", () => {
  const registry = new Registry("shell");
  registry.register("shell", (ui) => {
    ui.slots.add("app.root/v1", () => null);
    ui.navigation.defineArea("tools");
  });
  registry.register("view", (ui) => {
    ui.pages.register({
      id: "board",
      area: "tools",
      keepMounted: true,
      validate: ({ id }) => typeof id === "number",
      render: () => null,
    });
    ui.pages.register({ id: "other", area: "tools", render: () => null });
  });
  const history = registry.historyFor("local:desktop");
  const board = "view/board";
  const panel = () => history.get("tools");
  expect(panel().mounted).toHaveLength(0);
  history.open("tools", board, { id: 1 });
  history.open("tools", "view/other", {});
  history.set("tools", []);
  expect(panel().routes).toEqual([]);
  expect(panel().mounted).toEqual([{ page: board, params: { id: 1 } }]);
  expect(registry.historyFor("remote:phone").get("tools").mounted).toEqual([]);
  history.open("tools", "view/other", {});
  history.open("tools", board, { id: 2 });
  expect(panel().mounted).toHaveLength(2);
  expect(panel().mounted[0]).toEqual({ page: board, params: { id: 2 } });
  history.set("tools", []);
  registry.setEnabled("view", false);
  registry.setEnabled("view", true);
  expect(panel().mounted).toEqual([]);
});

test("areas enforce ownership, validate routes and keep independent history across updates", () => {
  const registry = new Registry("shell");
  const areas: Record<string, Area> = {};
  registry.register("shell", (ui) => {
    ui.navigation.defineArea("sidebar");
    ui.navigation.defineArea("settings");
    ui.slots.add("app.root/v1", () => {
      areas.sidebar = useArea("sidebar");
      areas.settings = useArea("settings");
      return (
        <>
          <PageOutlet area={areas.sidebar} />
          <PageOutlet area={areas.settings} />
        </>
      );
    });
  });
  const pages = (title: string) =>
    defineView((ui) => {
      const home = ui.pages.register({
        id: "home",
        area: "sidebar",
        render: () => <span>{title}</span>,
      });
      ui.navigation.add("sidebar", { id: "start", page: home, label: "Home" });
      ui.pages.register({
        id: "detail",
        area: "sidebar",
        validate: ({ id }) => typeof id === "number",
        render: ({ params }) => <span>Task {params.id}</span>,
      });
      ui.pages.register({
        id: "options",
        area: "settings",
        render: () => <span>Options</span>,
      });
    });
  registry.register("view", pages("Initial"));
  expect(() =>
    registry.register("duplicate", (ui) => ui.navigation.defineArea("sidebar")),
  ).toThrow("Area already owned");
  const client = new Client(async () => null);
  const render = () =>
    renderToStaticMarkup(<Runtime registry={registry} client={client} />);
  render();
  expect(areas.sidebar.items.map(({ label }) => label)).toEqual(["Home"]);
  expect(() => areas.sidebar.open("view/detail", { id: "bogus" })).toThrow(
    "Invalid parameters",
  );
  expect(() => areas.settings.open("view/home")).toThrow("Page unavailable");
  areas.sidebar.open("view/home");
  areas.settings.open("view/options");
  areas.sidebar.open("view/detail", { id: 12 });
  expect(render()).toContain("Task 12");
  expect(areas.settings.activeId).toBe("view/options");
  areas.sidebar.back();
  expect(render()).toContain("Initial");
  const rollback = registry.replace("view", pages("Replacement"));
  expect(render()).toContain("Replacement");
  rollback();
  expect(render()).toContain("Initial");
  registry.setEnabled("view", false);
  expect(() => areas.sidebar.open("view/home")).toThrow("Page unavailable");
  expect(render()).toBe("");
  expect(areas.sidebar.items).toHaveLength(0);
  registry.setEnabled("view", true);
  expect(render()).toBe("");
  expect(areas.sidebar.items).toHaveLength(1);
});
