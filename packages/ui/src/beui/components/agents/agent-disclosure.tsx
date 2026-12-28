"use client";

import { type HTMLMotionProps, motion } from "motion/react";
import { type CSSProperties, useState } from "react";
import { useReducedMotion } from "../../../hooks/use-reduced-motion";
import { cn } from "../../../lib/utils";
import { EASE_OUT } from "../../lib/ease";

export interface AgentDisclosureProps
  extends Omit<HTMLMotionProps<"div">, "animate" | "initial"> {
  open: boolean;
  unmountOnExit?: boolean;
  openHeight?: CSSProperties["height"];
}

/**
 * Shared reveal for collapsible agent content: a clip, fade and short drop,
 * never an animated height. The box takes its height as soon as it opens and
 * gives it up only once the closing reveal has played, so the exit is seen
 * and mirrors the entrance.
 */
export function AgentDisclosure({
  open,
  unmountOnExit = false,
  children,
  openHeight = "auto",
  className,
  style,
  transition,
  onAnimationComplete,
  ...props
}: AgentDisclosureProps) {
  const reduce = useReducedMotion();
  const [collapsed, setCollapsed] = useState(!open);
  if (open && collapsed) setCollapsed(false);

  return (
    <motion.div
      {...props}
      aria-hidden={!open}
      inert={!open}
      initial={false}
      animate={
        reduce
          ? { opacity: open ? 1 : 0 }
          : {
              opacity: open ? 1 : 0,
              clipPath: open ? "inset(0 0 0% 0)" : "inset(0 0 100% 0)",
              y: open ? 0 : -4,
            }
      }
      transition={
        transition ?? {
          duration: reduce ? 0 : open ? 0.22 : 0.14,
          ease: EASE_OUT,
        }
      }
      onAnimationComplete={(definition) => {
        if (!open) setCollapsed(true);
        onAnimationComplete?.(definition);
      }}
      className={cn("overflow-hidden", className)}
      style={{
        ...style,
        height: collapsed ? 0 : openHeight,
        pointerEvents: open ? undefined : "none",
        transformOrigin: "top",
      }}
    >
      {collapsed && unmountOnExit ? null : children}
    </motion.div>
  );
}
