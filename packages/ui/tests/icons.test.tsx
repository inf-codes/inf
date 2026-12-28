import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "../src/components/icons";
import { StatusDot } from "../src/components/status-dot";

test("every app icon has two distinct layers in the inherited color on the server", () => {
  for (const [name, Icon] of Object.entries(icons)) {
    const svg = renderToStaticMarkup(<Icon size={14} className="compact" />);
    const paths = Array.from(
      svg.matchAll(/<path d="([^"]+)"/g),
      (match) => match[1],
    );
    expect(paths, name).toHaveLength(2);
    expect(paths[0], name).not.toBe(paths[1]);
    expect(svg, name).toContain('fill="currentColor"');
    expect(svg, name).toContain('opacity="var(--icon-fill, 0.34)"');
    expect(svg, name).toContain('aria-hidden="true"');
    expect(svg, name).toContain('width="14" height="14"');
    expect(svg, name).toContain('class="compact"');
  }
});

test("labels opt status icons into the accessibility tree", () => {
  const spinner = renderToStaticMarkup(
    <icons.LoaderCircle
      aria-label="Applying"
      className="motion-safe:animate-spin"
    />,
  );
  expect(spinner).toContain('aria-label="Applying"');
  expect(spinner).toContain('role="img"');
  expect(spinner).toContain("motion-safe:animate-spin");
  expect(spinner).not.toContain("aria-hidden");
  const check = renderToStaticMarkup(<icons.Check aria-labelledby="status" />);
  expect(check).toContain('aria-labelledby="status"');
  expect(check).not.toContain("aria-hidden");
});

test("presence also changes shape when the connection drops", () => {
  const online = renderToStaticMarkup(<StatusDot active />);
  const offline = renderToStaticMarkup(<StatusDot active={false} />);
  expect(online.match(/<circle /g)).toHaveLength(2);
  expect(offline.match(/<circle /g)).toHaveLength(2);
  expect(online).not.toContain('fill="none"');
  expect(offline).toContain('stroke="currentColor" fill="none"');
});
