import { motion } from "motion/react";
import { EASE_OUT } from "../beui/lib/ease";
import { useReducedMotion } from "../hooks/use-reduced-motion";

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
      transition={{ duration: reduce ? 0 : 0.235, ease: EASE_OUT }}
    />
  );
}
