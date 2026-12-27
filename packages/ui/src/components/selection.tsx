import { motion, useReducedMotion } from "motion/react";
import { SPRING_LAYOUT } from "../beui/lib/ease";

// Only the decorative layer moves. Focus, hit targets and labels stay in place.
export function Selection({
  group,
  className = "bg-accent",
}: {
  group: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 -z-10 rounded-[inherit] ${className}`}
      initial={false}
      layoutId={reduce ? undefined : group}
      transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
    />
  );
}
