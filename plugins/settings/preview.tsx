import type { Palette } from "@inf.codes/plugin-theme-assist/palette";
import type { CSSProperties } from "react";

type Theme = "light" | "dark" | "oled";

export function Preview({ theme }: { theme: Theme | Palette }) {
  return (
    <span
      aria-hidden="true"
      className="flex aspect-[1.85] w-full bg-background"
      data-theme-preview={typeof theme === "string" ? theme : theme.mode}
      style={
        typeof theme === "string"
          ? undefined
          : (theme.variables as CSSProperties)
      }
    >
      <span className="flex w-[30%] flex-col gap-[7%] border-r border-border bg-sidebar p-[5%]">
        <span className="wb-logo aspect-[1.8] mb-[12%] w-1/2 text-foreground" />
        <span className="h-[6%] rounded-full bg-muted-foreground" />
        <span className="h-[6%] w-4/5 rounded-full bg-accent" />
        <span className="h-[6%] rounded-full bg-accent" />
      </span>
      <span className="flex flex-1 flex-col items-start gap-[8%] p-[7%]">
        <span className="h-1/5 w-3/5 self-end rounded-md bg-accent" />
        <span className="h-[5%] w-4/5 rounded-full bg-muted-foreground" />
        <span className="h-[5%] w-1/2 rounded-full bg-muted-foreground" />
        <span className="mt-auto flex h-[30%] w-full items-center justify-end rounded-md border border-input bg-card pr-[4%]">
          <span className="aspect-square h-1/2 rounded-full bg-primary" />
        </span>
      </span>
    </span>
  );
}
