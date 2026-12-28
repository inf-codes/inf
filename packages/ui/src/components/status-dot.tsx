// A 6px presence mark needs a solid core or a hollow ring even at 1x.
export function StatusDot({
  active,
  className = "",
}: {
  active: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-1.5 shrink-0 rounded-full ${className}`}
    >
      <svg
        aria-hidden="true"
        className="size-full"
        viewBox="0 0 6 6"
        fill="currentColor"
      >
        <circle cx="3" cy="3" r="3" opacity={active ? 0.4 : 0.14} />
        {active ? (
          <circle cx="3" cy="3" r="2" />
        ) : (
          <circle cx="3" cy="3" r="2.5" stroke="currentColor" fill="none" />
        )}
      </svg>
    </span>
  );
}
