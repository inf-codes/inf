import { Bot, Laptop } from "@inf.codes/ui/components/icons";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { cloneElement, useId } from "react";
import type { Target } from "./mentions";

const providerColors = new Map([
  ["inf.provider-codex", "light-dark(#087f64, #41d5ab)"],
  ["inf.provider-freehand", "light-dark(#a56508, #f7bd55)"],
  ["inf.provider-claude", "light-dark(#bf5736, #e98b6b)"],
  ["inf.provider-acp", "light-dark(#7052c9, #b5a0ff)"],
]);

export function TargetIcon({ target }: { target: Target }) {
  if (target.kind === "computer")
    return <Laptop aria-hidden className="size-4" />;
  return <AgentIcon providerId={target.providerId} />;
}

export function AgentIcon({ providerId }: { providerId: string }) {
  const gradient = useId();
  const icon = providerMark(providerId);
  if (!icon) return <Bot aria-hidden className="size-4 shrink-0" />;
  const fill = providerColors.get(providerId);
  if (fill) return cloneElement(icon, { fill });
  if (providerId !== "inf.provider-antigravity") return icon;
  return cloneElement(
    icon,
    { fill: `url(#${gradient})` },
    <defs>
      <linearGradient id={gradient} x1="30%" y1="0%" x2="46%" y2="100%">
        <stop stopColor="#ea5043" />
        <stop offset=".18" stopColor="#fbbc04" />
        <stop offset=".39" stopColor="#35ae73" />
        <stop offset=".65" stopColor="#4285f4" />
        <stop offset="1" stopColor="#3381ef" />
      </linearGradient>
    </defs>,
    icon.props.children,
  );
}

export function AgentMention({
  target,
  handle,
}: {
  target: Target;
  handle: string;
}) {
  const title =
    target.kind === "agent" && target.model
      ? [target.provider, target.model].join(" · ")
      : target.name;
  return (
    <span
      data-chat-mention={target.kind}
      title={title}
      dir="auto"
      className="inline-block max-w-full rounded-[0.38em] bg-foreground/[0.085] px-[0.33em] align-baseline text-[0.95em] leading-[1.42] font-medium text-foreground [overflow-wrap:anywhere] [&_svg]:me-[0.22em] [&_svg]:inline-block [&_svg]:size-[1em] [&_svg]:align-[-0.14em]"
    >
      <TargetIcon target={target} />
      {/* Preserve the exact handle in native selections and screen readers. */}
      <span className="inline-block w-0 opacity-0">@</span>
      {target.kind === "computer"
        ? handle
            .slice(1)
            .split(/(-)/)
            .map((part, i) =>
              part === "-" ? (
                <span key={i} className="opacity-0">
                  -
                </span>
              ) : (
                part
              ),
            )
        : handle.slice(1)}
    </span>
  );
}
