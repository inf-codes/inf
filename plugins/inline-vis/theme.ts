const tokens = [
  "background",
  "foreground",
  "muted",
  "muted-foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "accent",
  "accent-foreground",
  "border",
  "input",
  "ring",
  "destructive",
  "radius",
  "font-sans",
  "font-mono",
  "shadow-xs",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
];

export type FrameTheme = {
  appearance: "light" | "dark";
  variables: Record<string, string>;
};

export function frameTheme(): FrameTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const variables: Record<string, string> = {};
  for (const name of tokens) {
    const key = `--${name}`;
    const value = styles.getPropertyValue(key).trim();
    if (value) variables[key] = value;
  }
  return {
    appearance: root.classList.contains("dark") ? "dark" : "light",
    variables,
  };
}
