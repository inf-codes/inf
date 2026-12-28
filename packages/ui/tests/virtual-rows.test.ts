import { expect, test } from "bun:test";
import { RowLayout, rowSlice } from "../src/lib/virtual-rows";

test("fractional heights, expansion and collapse preserve the inverse offset lookup", () => {
  const keys = Array.from({ length: 10_000 }, (_, i) => String(i));
  const layout = new RowLayout(keys, new Map(), 60);
  const sizes = keys.map((_, i) => 20.25 + (i % 119));
  for (const [index, height] of sizes.entries()) layout.measure(index, height);
  for (const [index, height] of [
    [400, 8192],
    [401, 0],
    [402, 14.5],
    [9999, 60],
  ]) {
    sizes[index] = height;
    layout.measure(index, height);
  }
  let offset = 0;
  for (let index = 0; index < sizes.length; index++) {
    if (index % 137 === 0 || (index >= 399 && index <= 404)) {
      expect(layout.offset(index)).toBe(offset);
      if (sizes[index]) {
        expect(layout.at(offset)).toBe(index);
        expect(layout.at(offset + sizes[index] - 0.125)).toBe(index);
      }
    }
    offset += sizes[index];
  }
  expect(layout.offset(keys.length)).toBe(offset);
  expect(layout.at(-100)).toBe(0);
  expect(layout.at(offset + 100)).toBe(keys.length - 1);
});

test("reusing a measured row by key keeps its offset across a prepend and a reorder", () => {
  const heights = new Map([
    ["one", 312.5],
    ["two", 98],
    ["three", 43],
  ]);
  const before = new RowLayout(["one", "two", "three"], heights, 100);
  const original = before.offset(1) + 35;
  const key = before.keys[before.at(original)];
  const after = new RowLayout(["zero", "three", "one", "two"], heights, 100);
  const index = after.indices.get(key);
  expect(index).toBe(3);
  expect(after.offset(index ?? 0) + 35).toBe(original + 143);
  after.measure(0, 150);
  expect(after.offset(index ?? 0) + 35).toBe(original + 193);
});

test("the buffered range is stable inside the inner margin and jumps directly to distant rows", () => {
  const keys = Array.from({ length: 5_000 }, (_, i) => String(i));
  const layout = new RowLayout(keys, new Map(), 50);
  const first = layout.window(0, 600);
  expect(first).toEqual({ first: 0, end: 22 });
  expect(layout.window(90, 600, first)).toBe(first);
  const next = layout.window(160_000, 600, first);
  expect(next.first).toBeGreaterThan(3100);
  expect(next.first).toBeLessThan(3200);
  expect(next.end - next.first).toBeLessThan(35);
  expect(layout.window(0, 600, next)).toEqual(first);
  const empty = new RowLayout([], new Map(), 50);
  expect(empty.window(0, 600)).toEqual({ first: 0, end: 0 });
});

test("retained rows, disjoint groups and spacers cover each logical pixel exactly once", () => {
  const keys = Array.from({ length: 1_000 }, (_, i) => String(i));
  const layout = new RowLayout(keys, new Map(), 40);
  layout.measure(4, 225.5);
  layout.measure(960, 72);
  const range = layout.window(20_000, 400);
  const keep = [4, 5, 500, 960, 999];
  for (const [from, to] of [
    [0, 1000],
    [1, 200],
    [201, 720],
    [721, 1000],
    [24, 24],
  ]) {
    const { rows, after } = rowSlice(layout, range, keep, from, to);
    let cursor = layout.offset(from);
    for (const { index, before } of rows) {
      expect(cursor + before).toBe(layout.offset(index));
      cursor = layout.offset(index + 1);
    }
    expect(cursor + after).toBe(layout.offset(to));
    expect(rows.map((row) => row.index)).toEqual(
      keys
        .map(Number)
        .filter(
          (i) =>
            i >= from &&
            i < to &&
            ((i >= range.first && i < range.end) || keep.includes(i)),
        ),
    );
  }
});
