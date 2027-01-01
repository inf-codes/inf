import { type NamedTheme, validTheme } from "@inf.codes/plugin-sdk/themes";

export const night: NamedTheme = {
  name: "Night Harbor",
  colors: {
    background: "#111827",
    canvas: "#101522",
    frame: "#151D2C",
    sidebar: "#192235",
    card: "#202C40",
    popover: "#26344B",
    foreground: "#ECF3FF",
    secondary: "#B7C7DA",
    primary: "#86D5FA",
    selection: "#324F68",
    border: "#405569",
    focus: "#A4E8FF",
  },
};

export function accept(value: unknown) {
  return validTheme(value) ? value : null;
}
