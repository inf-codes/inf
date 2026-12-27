import {
  Component,
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import type { PluginContext } from "./state";

export interface Plugin {
  id: string;
  slot?: string;
  Component: ComponentType<PluginContext>;
}

interface Registry {
  context: PluginContext;
  slots: ReadonlyMap<string, readonly Plugin[]>;
}

const RegistryContext = createContext<Registry | null>(null);
const Parents = createContext<readonly string[]>([]);

function indexPlugins(plugins: readonly Plugin[]) {
  const slots = new Map<string, Plugin[]>();
  const ids = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin.id || ids.has(plugin.id)) {
      throw new Error(`Invalid or duplicate plugin ID: ${plugin.id}`);
    }

    ids.add(plugin.id);
    const name = plugin.slot ?? "root";
    const list = slots.get(name) ?? [];
    list.push(plugin);
    slots.set(name, list);
  }
  return slots;
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function Slot({ name }: { name: string }) {
  const registry = useContext(RegistryContext);
  const parents = useContext(Parents);
  if (!registry || parents.includes(name)) return null;

  const plugins = registry.slots.get(name);
  if (!plugins) return null;

  return (
    <Parents value={[...parents, name]}>
      {plugins.map(({ id, Component }) => (
        <Boundary key={id}>
          <Component {...registry.context} />
        </Boundary>
      ))}
    </Parents>
  );
}

export function PluginHost({
  plugins,
  ...context
}: PluginContext & { plugins: readonly Plugin[] }) {
  const slots = useMemo(() => indexPlugins(plugins), [plugins]);

  return (
    <RegistryContext value={{ slots, context }}>
      <Slot name="root" />
    </RegistryContext>
  );
}
