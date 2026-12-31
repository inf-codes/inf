import { expect, test } from "bun:test";
import { badge, hitTest, region, relativePoint } from "../annotations";

test("drawing in a panned, enlarged viewport keeps the same image coordinates", () => {
  const rect = { x: -180, y: -70, width: 800, height: 400 };
  const start = relativePoint({ x: 220, y: 130 }, rect);
  const end = relativePoint({ x: 20, y: 30 }, rect);
  expect(region(start, end, rect)).toEqual({
    x: 0.25,
    y: 0.25,
    width: 0.25,
    height: 0.25,
  });
  expect(relativePoint({ x: 999, y: -140 }, rect)).toEqual({ x: 1, y: 0 });
});

test("minor touch drift makes a pin and edge pins stay selectable", () => {
  const size = { width: 320, height: 480 };
  const start = { x: 1, y: 0 };
  const pin = region(start, { x: 0.99, y: 0.005 }, size);
  expect(pin).toEqual({ ...start, width: 0, height: 0 });
  const center = badge(pin, size, 12);
  expect(center).toEqual({ x: 308, y: 12 });
  expect(
    hitTest(
      [{ ...pin, text: "Corner" }],
      relativePoint(center, { ...size, x: 0, y: 0 }),
      size,
    ),
  ).toBe(0);
});

test("tapping a marker selects its note above any overlapping rectangles", () => {
  const notes = [
    { x: 0.4, y: 0.4, width: 0, height: 0, text: "Pin" },
    { x: 0.2, y: 0.2, width: 0.5, height: 0.5, text: "Box" },
    { x: 0.1, y: 0.1, width: 0.5, height: 0.5, text: "Top" },
  ];
  const size = { width: 800, height: 400 };
  expect(hitTest(notes, { x: 0.4, y: 0.4 }, size)).toBe(0);
  expect(hitTest(notes, { x: 0.5, y: 0.5 }, size)).toBe(2);
  expect(hitTest(notes, { x: 0.9, y: 0.9 }, size)).toBe(-1);
});
