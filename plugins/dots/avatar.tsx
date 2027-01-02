import { useId } from "react";
import type { Appearance } from "./protocol";

const colors: Record<string, string> = {
  green: "#94cd4b",
  lime: "#b9df59",
  mint: "#80d4ab",
  forest: "#74af57",
  pink: "#f187a9",
  rose: "#ec8196",
  violet: "#be8bff",
  purple: "#bb73d8",
  blue: "#729afa",
  sky: "#79c4f1",
  indigo: "#8580ed",
  red: "#f47d6c",
  gold: "#ffc953",
  yellow: "#f7d54b",
  orange: "#fb925f",
  peach: "#f2af83",
  white: "#eff0ff",
  gray: "#b5beca",
  black: "#626577",
};

// A local still from the profile's visual traits. No remote pictures or
// third-party scripts are loaded into the workbench.
export function Avatar({
  look,
  size = 40,
}: {
  look?: Appearance;
  size?: number;
}) {
  const prefix = useId().replaceAll(":", "");
  const light = `${prefix}-light`;
  const shade = `${prefix}-shade`;
  const shape = `${look?.character ?? ""} ${look?.shape ?? ""}`.toLowerCase();
  const frog = /todd|frog|toad/.test(shape);
  const glasses =
    !!look?.eyewear && !/^(?:off|none|default|no_eyewear)$/i.test(look.eyewear);
  const bow = look?.accessories.some((part) =>
    /^(?:bow(?:[-_ ]?tie)?|bowtie[-_ ]\w+)$/i.test(part),
  );
  const color = look?.color.toLowerCase() ?? "";
  const fill =
    (/^#[\da-f]{6}$/.test(color)
      ? color
      : Object.hasOwn(colors, color)
        ? colors[color]
        : undefined) ?? (frog ? "#8eca46" : "#a69bfb");
  const eyes = frog ? [35, 65] : [38, 62];
  const y = frog ? 26 : 46;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <defs>
        <radialGradient id={light} cx=".31" cy=".15" r=".86">
          <stop stopColor="white" stopOpacity=".34" />
          <stop offset=".5" stopColor="white" stopOpacity="0" />
          <stop offset=".84" stopColor="#0d1318" stopOpacity=".15" />
          <stop offset="1" stopColor="#101219" stopOpacity=".39" />
        </radialGradient>
        <linearGradient id={shade} x2=".35" y2="1">
          <stop stopColor="#3a3745" />
          <stop offset="1" stopColor="#14131a" />
        </linearGradient>
      </defs>
      {[fill, `url(#${light})`].map((paint) => {
        const id = paint;
        if (frog)
          return (
            <path
              key={id}
              fill={paint}
              d="M8 55Q8 43 17 34C17 16 22 11 32 11C42 11 43 22 50 22S58 11 68 11C78 11 83 16 83 34Q92 43 92 55C92 75 78 82 50 82S8 75 8 55Z"
            />
          );
        if (/heart|iris/.test(shape))
          return (
            <path
              key={id}
              fill={paint}
              d="M50 25C33 0 5 15 8 39C9 53 24 72 43 86Q50 91 57 86C76 72 91 53 92 39C95 15 67 0 50 25Z"
            />
          );
        if (/triangle|alfred/.test(shape))
          return (
            <path
              key={id}
              fill={paint}
              d="M34 22Q50 -2 66 22L89 62Q97 84 73 84H27Q3 84 11 62Z"
            />
          );
        return (
          <rect
            key={id}
            x="10"
            y="12"
            width="80"
            height="75"
            rx={/cube|square|codex/.test(shape) ? 18 : 36}
            fill={paint}
          />
        );
      })}
      {eyes.map((x) => (
        <g key={x}>
          {frog && (
            <ellipse
              cx={x}
              cy={y + 1}
              rx="8.5"
              ry="9.5"
              fill="#162019"
              opacity=".22"
            />
          )}
          {frog && <ellipse cx={x} cy={y} rx="7.5" ry="8.5" fill="#faf7ef" />}
          <ellipse
            cx={x}
            cy={y}
            rx={frog ? 5.5 : 4.7}
            ry={frog ? 6.7 : 6.4}
            fill="#111118"
          />
          <circle
            cx={x - 1.6}
            cy={y - 2.6}
            r="1.45"
            fill="white"
            opacity=".72"
          />
          {glasses && (
            <circle
              cx={x}
              cy={y}
              r={frog ? 12 : 11}
              stroke="#24222c"
              strokeWidth="3"
              fill={/sun/i.test(look.eyewear) ? "#1e1c24" : "none"}
            />
          )}
        </g>
      ))}
      {glasses && (
        <path
          d={frog ? "M46 26 Q50 23 54 26" : "M48 46 Q50 44 52 46"}
          stroke="#24222c"
          strokeWidth="3.5"
          fill="none"
        />
      )}
      {bow && (
        <g fill={`url(#${shade})`} stroke="#14131a" strokeWidth="1">
          <path d="M50 79L33 72Q27 70 28 81T34 90L50 83L66 90Q73 92 72 81T67 72Z" />
          <rect x="45" y="76" width="10" height="10" rx="4" />
        </g>
      )}
    </svg>
  );
}
