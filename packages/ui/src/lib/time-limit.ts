const units = [
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1000],
  ["millisecond", 1],
] as const;

/** Keep multi-day limits in hours so they match the configured session. */
export function formatTimeLimit(ms: number | undefined, locale: string) {
  if (!ms || !Number.isSafeInteger(ms) || ms < 0) return;
  for (const [unit, scale] of units) {
    if (ms < scale) continue;
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "long",
      maximumFractionDigits: 1,
    }).format(ms / scale);
  }
}
