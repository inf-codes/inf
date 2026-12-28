import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

export function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      nativeButton
      render={<button type="button" />}
      className={cn(
        "group/switch inline-flex h-[44px] w-[48px] shrink-0 items-center justify-center rounded-[4px] outline-none focus-visible:outline-2 focus-visible:outline-ring data-disabled:cursor-default data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none flex h-[22px] w-[38px] items-center rounded-full bg-muted-foreground p-[3px] transition-colors duration-(--duration-press) group-data-checked/switch:bg-primary forced-colors:outline">
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className="size-[16px] rounded-full bg-background transition-[translate,scale,background-color] duration-(--duration-reveal) ease-ui group-active/switch:scale-x-115 group-active/switch:scale-y-90 data-checked:translate-x-[16px] data-checked:bg-primary-foreground forced-colors:bg-[ButtonText] forced-colors:data-checked:bg-[Highlight]"
        />
      </span>
    </SwitchPrimitive.Root>
  );
}
