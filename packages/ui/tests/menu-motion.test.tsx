import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MenuHighlights,
  MenuOption,
  menuPanelStyle,
} from "../src/components/menu-motion";

test("the popup follows the collision-adjusted side and the trigger's origin until unmount", () => {
  for (const [side, axis, towards] of [
    ["top", "Y", 1],
    ["bottom", "Y", -1],
    ["left", "X", 1],
    ["right", "X", -1],
  ] as const) {
    const opening = menuPanelStyle(
      { side, transitionStatus: "starting", instant: undefined },
      false,
    );
    const open = menuPanelStyle(
      { side, transitionStatus: undefined, instant: undefined },
      false,
    );
    const closing = menuPanelStyle(
      { side, transitionStatus: "ending", instant: undefined },
      false,
    );
    expect(opening.transformOrigin).toBe("var(--transform-origin)");
    expect(opening.transform).toBe(
      `translate${axis}(${towards * 6}px) scale(0.94)`,
    );
    expect(opening.opacity).toBe(0);
    expect(open.transform).toBe("none");
    expect(open.opacity).toBe(1);
    expect(open.transition).toContain("var(--duration-reveal)");
    expect(closing.transform).toBe(
      `translate${axis}(${towards * 3}px) scale(0.97)`,
    );
    expect(closing.transition).toContain("var(--duration-press)");
    expect(closing.opacity).toBe(0);
    expect(closing.pointerEvents).toBe("none");
  }
});

test("reduced motion, keyboard activation, dismissal and trigger-aligned selects skip transitions", () => {
  for (const [side, instant, reduce] of [
    ["top", undefined, true],
    ["bottom", "click", false],
    ["left", "dismiss", false],
    ["none", undefined, false],
  ] as const) {
    for (const transitionStatus of ["starting", undefined, "ending"]) {
      const style = menuPanelStyle({ side, instant, transitionStatus }, reduce);
      expect(style.transition).toBe("none");
      expect(style.transform).toBe("none");
      expect(style.opacity).toBe(transitionStatus === "ending" ? 0 : 1);
    }
  }
});

test("one decorative layer per list, independent of row count or dividers", () => {
  const view = renderToStaticMarkup(
    <MenuHighlights>
      <MenuOption type="button" aria-pressed={false}>
        No project
      </MenuOption>
      <MenuOption type="button" aria-pressed>
        Inf
      </MenuOption>
      <hr />
      <MenuOption type="button" disabled>
        Add project
      </MenuOption>
    </MenuHighlights>,
  );
  expect(view.match(/data-menu-highlight=/g)).toHaveLength(1);
  expect(view.match(/data-menu-option=/g)).toHaveLength(3);
  expect(view).toContain("pointer-events-none invisible absolute");
  expect(view).toContain('aria-pressed="true"');
  expect(view).toContain("disabled");
  expect(view).not.toContain('role="menuitem"');
});
