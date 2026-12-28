// The text always carries the meaning, including in monochrome and
// forced-color modes. Only the data marker receives a semantic color.
export function Outcome({ status }: { status: string }) {
  const tone =
    status === "completed"
      ? "bg-emerald-900 dark:bg-emerald-300"
      : status === "failed"
        ? "bg-red-900 dark:bg-red-300"
        : status === "running"
          ? "bg-sky-900 dark:bg-sky-300"
          : null;
  if (!tone) return null;
  return (
    <span
      aria-hidden="true"
      data-run-state={status}
      className={`me-1.5 inline-block size-2 shrink-0 rounded-full align-baseline ${tone}`}
    />
  );
}
