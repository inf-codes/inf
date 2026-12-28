import { isObject, type Json } from "@inf.codes/plugin-sdk";

type Size = { bytes: number; count: number; partial: boolean };
type Category =
  | "history"
  | "text"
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
  payloads: Row[];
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
  const {
    database,
    artifacts,
    browser,
    allocated,
    tables,
    payloads = null,
  } = value;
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
  const contents: Row[] = [];
  const categories = ["history", "attachments", "images"] as const;
  if (tables !== null) {
    if (!isObject(tables) || database.partial || payloads !== null) return null;
    let other = database.bytes;
    for (const key of categories) {
      const table = tables[key];
      if (!size(table) || table.partial || table.bytes > other) return null;
      rows.push({ ...table, key });
      other -= table.bytes;
    }
    rows.push({ key: "other", bytes: other, count: 0, partial: false });
  } else {
    rows.push({ ...database, key: "database" });
    if (payloads !== null) {
      if (!isObject(payloads)) return null;
      for (const key of categories) {
        const content = payloads[key];
        if (!size(content)) return null;
        contents.push({ ...content, key: key === "history" ? "text" : key });
      }
    }
  }
  rows.push({ ...artifacts, key: "artifacts" }, { ...browser, key: "browser" });
  return {
    total,
    allocated,
    partial: rows.some((row) => row.partial),
    breakdown: tables !== null,
    rows: rows.sort((a, b) => b.bytes - a.bytes),
    payloads: contents.sort((a, b) => b.bytes - a.bytes),
  };
}

export function formatSize(
  bytes: number,
  language: string,
  lowerBound = false,
) {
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
  const digits = bytes < 10 ? 2 : 1;
  const scale = 10 ** digits;
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: units[unit],
    maximumFractionDigits: digits,
  }).format(lowerBound ? Math.floor(bytes * scale) / scale : bytes);
}
