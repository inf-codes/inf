import { expect, test } from "bun:test";
import { formatSize, readUsage } from "./model";

const size = (bytes: number) => ({ bytes, count: 1, partial: false });
const fixture = {
  database: size(1000),
  artifacts: size(200),
  browser: size(50),
  tables: { history: size(500), images: size(100), attachments: size(300) },
  allocated: 12288,
};

test("table estimates partition file size, distinct from disk allocation", () => {
  const result = readUsage(fixture);
  expect(result?.total).toBe(1250);
  expect(result?.allocated).toBe(12288);
  expect(result?.rows.reduce((sum, row) => sum + row.bytes, 0)).toBe(1250);
  expect(result?.rows.find((row) => row.key === "other")?.bytes).toBe(100);
  expect(result?.rows[0].key).toBe("history");
  expect(formatSize(1250000, "ru")).toMatch(/1,25\s*МБ/i);
  expect(formatSize(1250000, "en")).toMatch(/1.25\s*MB/);
});

test("incomplete reports retain known totals and never imply empty tables", () => {
  const result = readUsage({
    ...fixture,
    tables: null,
    allocated: null,
    browser: { ...size(0), partial: true },
  });
  expect(result).toMatchObject({
    total: 1200,
    partial: true,
    breakdown: false,
  });
  expect(result?.rows.map((row) => row.key)).toEqual([
    "database",
    "artifacts",
    "browser",
  ]);
});

test("reject malformed remote data and estimates outside the measured database", () => {
  for (const change of [
    { database: size(899) },
    { browser: size(-1) },
    { allocated: "123" },
    { tables: {} },
    { browser: size(Number.MAX_SAFE_INTEGER) },
  ])
    expect(readUsage({ ...fixture, ...change })).toBeNull();
});
