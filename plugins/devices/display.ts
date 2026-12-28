import {
  isObject,
  type Json,
  type NetworkView,
  useNetworkView,
} from "@inf.codes/plugin-sdk";
import {
  Briefcase,
  Cloud,
  Cpu,
  Gamepad2,
  Globe,
  House,
  Laptop,
  Monitor,
  Server,
  Smartphone,
  SquareTerminal,
  Tablet,
} from "@inf.codes/ui/components/icons";
import { useMemo } from "react";
import { deviceSnapshot } from "../binding";

export const icons = {
  monitor: Monitor,
  laptop: Laptop,
  server: Server,
  smartphone: Smartphone,
  tablet: Tablet,
  terminal: SquareTerminal,
  cpu: Cpu,
  cloud: Cloud,
  globe: Globe,
  house: House,
  briefcase: Briefcase,
  gamepad: Gamepad2,
};

export type IconName = keyof typeof icons;
export const iconNames = Object.keys(icons) as IconName[];

export function validName(name: string) {
  return (
    Array.from(name.trim()).length <= 48 &&
    !/[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(
      name,
    )
  );
}

export function display(
  id: string,
  value: Json | undefined,
  fallback: IconName,
) {
  const profile = isObject(value) ? value : {};
  const name =
    typeof profile.name === "string" && validName(profile.name)
      ? profile.name.trim()
      : "";
  const icon = iconNames.find((key) => key === profile.icon) ?? fallback;
  return {
    id,
    name,
    icon,
    fallback,
    Icon: icons[icon],
    label: name || id,
    fullName: name && name !== id ? [name, id].join(" · ") : id,
  };
}

export type DeviceDisplay = ReturnType<typeof display>;

export function phoneDisplay(id: string, source: Json | undefined) {
  const phones =
    isObject(source) && isObject(source.phones) ? source.phones : {};
  return display(
    id,
    Object.hasOwn(phones, id) ? phones[id] : undefined,
    "smartphone",
  );
}

export function computerDisplay(
  id: string,
  node?: NetworkView["nodes"][string],
) {
  const data = node?.snapshot?.plugins;
  const details = data?.devices;
  return display(
    id,
    isObject(details) ? details.computer : undefined,
    isObject(data?.window) || !data ? "monitor" : "server",
  );
}

// Names are presentation only. Disambiguate duplicates, including a custom
// name that happens to match another machine's routing ID.
export function computers(nodes: NetworkView["nodes"]) {
  const entries = new Map<string, DeviceDisplay>();
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const [id, node] of Object.entries(nodes)) {
    const item = computerDisplay(id, node);
    const key = item.label.toLowerCase();
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
    entries.set(id, item);
  }
  for (const item of entries.values()) {
    if (repeated.has(item.label.toLowerCase())) item.label = item.fullName;
  }
  return (id: string) => entries.get(id) ?? computerDisplay(id);
}

export function useComputers() {
  const nodes = useNetworkView(deviceSnapshot)?.nodes;
  return useMemo(() => computers(nodes ?? {}), [nodes]);
}
