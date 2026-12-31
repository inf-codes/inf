export const maxLimit = 10_000;

export type Limits = {
  limit: number | null;
  overallLimit: number | null;
};
export type Settings = Limits & { revision: number };

export function validLimit(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 1 &&
      value <= maxLimit)
  );
}

// Keep invalid input distinct from clearing an override.
export function parseDraft(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return validLimit(value) ? value : undefined;
}

export function decide(
  settings: Limits,
  running: number,
  overallRunning: number,
  availableParallelism: number,
) {
  const automatic =
    Number.isSafeInteger(availableParallelism) && availableParallelism > 0
      ? availableParallelism
      : 1;
  const limit = settings.limit ?? automatic;
  const { overallLimit } = settings;
  return {
    allow:
      running < limit &&
      (overallLimit === null || overallRunning < overallLimit),
    limit,
    overallLimit,
  };
}
