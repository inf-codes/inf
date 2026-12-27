import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";
import { motion, useReducedMotion } from "motion/react";
import { SPRING_PRESS } from "../beui/lib/ease";

export function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  const reduce = useReducedMotion();
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      nativeButton
      render={<button type="button" />}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-foreground/20 bg-foreground/10 p-0.5 outline-none transition-colors after:absolute after:-inset-x-2 after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-checked:bg-primary data-disabled:cursor-default data-disabled:opacity-50 pointer-coarse:after:-inset-y-3.5",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none size-3.5 text-foreground data-checked:text-primary-foreground"
        render={(props, state) => (
          <span {...props}>
            <motion.span
              className="block size-full rounded-full bg-current shadow-xs"
              initial={false}
              animate={{ x: state.checked ? 16 : 0 }}
              transition={reduce ? { duration: 0 } : SPRING_PRESS}
            />
          </span>
        )}
      />
    </SwitchPrimitive.Root>
  );
}
