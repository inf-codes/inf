import { expect, test } from "bun:test";
import { qrMatrix, qrPath } from "../../../plugins/devices/qr";
import { terminalQr } from "../src/devices";

test("pairing QR renderers reject malformed, oversized and control-character output", () => {
  for (const bad of [
    null,
    [],
    [1],
    "qr",
    Array(21).fill("1"),
    Array(20).fill("0".repeat(20)),
    Array(22).fill("0".repeat(22)),
    Array(181).fill("0".repeat(181)),
    Array(21).fill(`${"0".repeat(20)}\x1b`),
  ]) {
    expect(() => qrMatrix(bad)).toThrow("Invalid QR data");
    expect(() => terminalQr(bad, 200)).toThrow("Invalid QR data");
  }
});

test("terminal preserves the four-module border and black-on-white orientation", () => {
  const rows = Array<string>(21).fill("0".repeat(21));
  rows[0] = `101${"0".repeat(18)}`;
  rows[1] = `011${"0".repeat(18)}`;
  rows[20] = `${"0".repeat(20)}1`;
  expect(() => terminalQr(rows, 28)).toThrow("29 columns");
  const lines = terminalQr(rows, 29).split("\n");
  expect(lines).toHaveLength(15);
  expect(lines[0]).toBe(`\x1b[30;107m${" ".repeat(29)}\x1b[0m`);
  expect(lines[2]).toContain("    ▀▄█");
  expect(lines[12]).toContain("▀    \x1b[0m");
  expect(lines.at(-1)).toEqual(lines[0]);
  expect(qrPath(rows)).toBe(
    "M0 0h1v1h-1zM2 0h1v1h-1zM1 1h2v1h-2zM20 20h1v1h-1z",
  );
});
