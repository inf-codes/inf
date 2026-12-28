import { isObject, type Json } from "@inf.codes/plugin-sdk";

type Size = { bytes: number; count: number; partial: boolean };
type Category =
  | "history"
  | "attachments"
  | "images"
  | "artifacts"
  | "browser"
  | "other"
  | "database";
type Row = Size & { key: Category };

export type Usage = {
  total: number;
  allocated: number | null;
  partial: boolean;
  breakdown: boolean;
  rows: Row[];
};

function natural(value: Json): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function size(value: Json): value is Size {
  return (
    isObject(value) &&
    natural(value.bytes) &&
    natural(value.count) &&
    typeof value.partial === "boolean"
  );
}

export function readUsage(value: Json): Usage | null {
  if (!isObject(value)) return null;
  const { database, artifacts, browser, allocated, tables } = value;
  if (
    !size(database) ||
    !size(artifacts) ||
    !size(browser) ||
    !(allocated === null || natural(allocated))
  )
    return null;

  const total = database.bytes + artifacts.bytes + browser.bytes;
  if (!natural(total)) return null;
  const rows: Row[] = [];
  if (tables !== null) {
    if (!isObject(tables) || database.partial) return null;
    let other = database.bytes;
    for (const key of ["history", "attachments", "images"] as const) {
      const table = tables[key];
      if (!size(table) || table.partial || table.bytes > other) return null;
      rows.push({ ...table, key });
      other -= table.bytes;
    }
    rows.push({ key: "other", bytes: other, count: 0, partial: false });
  } else {
    rows.push({ ...database, key: "database" });
  }
  rows.push({ ...artifacts, key: "artifacts" }, { ...browser, key: "browser" });
  return {
    total,
    allocated,
    partial: rows.some((row) => row.partial),
    breakdown: tables !== null,
    rows: rows.sort((a, b) => b.bytes - a.bytes),
  };
}

export function formatSize(bytes: number, language: string) {
  const units = [
    "byte",
    "kilobyte",
    "megabyte",
    "gigabyte",
    "terabyte",
    "petabyte",
  ];
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000;
    unit++;
  }
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: units[unit],
    maximumFractionDigits: bytes < 10 ? 2 : 1,
  }).format(bytes);
}
