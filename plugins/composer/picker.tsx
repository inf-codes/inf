import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Bot,
  Check,
  Ellipsis,
  LoaderCircle,
  MessageSquareOff,
  RefreshCw,
  RotateCcw,
  Search,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import {
  MenuHighlights,
  MenuOption,
} from "@inf.codes/ui/components/menu-motion";
import { useVirtualRows } from "@inf.codes/ui/hooks/use-virtual-rows";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useCatalog } from "./model-catalog";
import { useModelLabels } from "./model-i18n";
import { ExtraOptions, ModelControls } from "./model-options";
import type { AgentInfo, Choice, Model, ModelSelector } from "./models";
import { modelChoice, notes, ready, searchModels } from "./models";

interface Props extends ModelSelector {
  nodeId: string;
  device?: string;
  lockedProvider?: boolean;
  adjust?: (choice: Choice) => void;
  inputRef?: Ref<HTMLInputElement>;
}

type Row =
  | { label: ReactNode }
  | { provider: AgentInfo; model?: Model; position: number };

type Catalog = { rows: Row[]; keys: string[]; options: number[] };

function VirtualModels({
  catalog,
  viewport,
  jump,
  render,
  wrap,
}: {
  catalog: Catalog;
  viewport: RefObject<HTMLDivElement | null>;
  jump: Ref<(index: number) => void>;
  render: (index: number) => ReactNode;
  wrap: (options: ReactNode) => ReactNode;
}) {
  const { keys, rows, options } = catalog;
  const window = useVirtualRows({ keys, viewport, estimate: 40 });
  useImperativeHandle(jump, () => window.scrollTo, [window.scrollTo]);
  const slice = window.slice();
  return wrap(
    <div ref={window.root} className="shrink-0">
      <ul
        className="m-0 flex list-none flex-col p-0"
        style={{ paddingBottom: slice.after }}
      >
        {slice.rows.map(({ index, before }) => {
          const row = rows[index];
          const position = "position" in row ? row.position + 1 : undefined;
          return (
            <li
              key={keys[index]}
              ref={window.measure}
              data-virtual-row={index}
              role={position ? undefined : "presentation"}
              aria-setsize={position ? options.length : undefined}
              aria-posinset={position}
              style={{ marginTop: before }}
            >
              {render(index)}
            </li>
          );
        })}
      </ul>
    </div>,
  );
}

export function Picker({
  nodeId,
  load,
  providers,
  choice,
  previousChoice,
  choose,
  adjust,
  manage,
  lockedProvider,
  device = nodeId,
  inputRef,
}: Props) {
  const t = useModelLabels();
  const fixed = lockedProvider ? choice?.provider : undefined;
  const agents = useMemo(
    () =>
      providers.filter(
        (agent) =>
          ready(agent) && agent.id !== notes && (!fixed || fixed === agent.id),
      ),
    [providers, fixed],
  );
  const canUseNotes =
    !fixed &&
    choice?.provider !== notes &&
    providers.some((item) => item.id === notes && ready(item));
  const [browsing, browse] = useState(fixed ?? choice?.provider);
  const agent =
    agents.find((item) => item.id === browsing) ??
    (!fixed ? agents[0] : undefined);
  const [query, search] = useState("");
  const [pending, setPending] = useState<Choice>();
  const list = useRef<HTMLDivElement>(null);
  const searching = !!query.trim();
  const shown = useMemo(
    () => (searching && !fixed ? agents : agent ? [agent] : []),
    [searching, fixed, agents, agent],
  );
  const { entries, loading, refresh } = useCatalog(
    nodeId,
    load,
    shown.map((item) => item.id),
  );
  const entry = agent && entries?.get(agent.id);
  const models = entry?.models;
  function settingsFor(id?: string) {
    if (pending && pending.provider === id) return pending;
    if (choice && choice.provider === id) return choice;
    if (previousChoice && previousChoice.provider === id) return previousChoice;
    return null;
  }
  const previous = settingsFor(agent?.id);
  const selected = previous?.model
    ? models?.find((item) => item.id === previous.model)
    : undefined;
  const fallback = models?.find((item) => item.default);
  const active = selected ?? (!previous?.model ? fallback : undefined);
  const missing = !!previous?.model && !!models && !selected;
  const checkedChoice = choice;
  const draft = agent && modelChoice(agent, selected, previous, fallback);
  const jump = useRef<((index: number) => void) | null>(null);
  const catalog = useMemo(() => {
    const rows: Row[] = [];
    const keys: string[] = [];
    const options: number[] = [];
    const label = (key: string, label: ReactNode) => {
      keys.push(key);
      rows.push({ label });
    };
    const option = (provider: AgentInfo, model?: Model) => {
      keys.push(JSON.stringify([provider.id, model?.id]));
      options.push(rows.length);
      rows.push({ provider, model, position: options.length - 1 });
    };
    let failed = false;
    for (const provider of shown) {
      const result = entries.get(provider.id);
      const items = result?.models
        ? searchModels(result.models, query, provider)
        : [];
      const error = result?.error;
      if (!error && !items.length) continue;
      if (error) failed = true;
      if ((searching && !fixed) || error) {
        label(
          JSON.stringify([provider.id]),
          <>
            {searching && !fixed && (
              <div className="flex items-center gap-2 px-2.5 pt-2 pb-1 text-xs text-muted-foreground">
                {provider.icon}
                <span className="truncate">{provider.name}</span>
              </div>
            )}
            {error && (
              <p
                role="alert"
                className="p-3 text-xs leading-5 text-muted-foreground"
              >
                {t(error)}
              </p>
            )}
          </>,
        );
      }
      for (const model of items) option(provider, model);
    }
    if (!options.length && (loading || !failed))
      label(
        "status",
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          {t(
            loading ? "loadingModels" : searching ? "noMatches" : "emptyModels",
          )}
        </p>,
      );
    if (agent && !searching && !loading && !models?.length) option(agent);
    return { rows, keys, options };
  }, [shown, entries, query, searching, fixed, loading, agent, models]);

  const { rows, keys, options } = catalog;

  function select(provider: AgentInfo, model?: Model) {
    const next = modelChoice(
      provider,
      model,
      settingsFor(provider.id),
      provider.id === agent?.id ? fallback : undefined,
    );
    choose(next);
  }
  function update(next: Choice) {
    if (!agent || missing || !models) return;
    const saved = modelChoice(agent, selected, next, fallback);
    setPending(saved);
    if (choice?.provider === agent.id) adjust?.(saved);
  }
  function renderRow(index: number) {
    const row = rows[index];
    if ("label" in row) return row.label;
    const { provider, model, position } = row;
    if (!model)
      return (
        <MenuOption
          type="button"
          className="w-full justify-start text-(length:--text-ui) pointer-coarse:h-11"
          data-model-position={position}
          onClick={() => select(provider)}
        >
          {t("providerDefault")}
        </MenuOption>
      );
    const checked =
      checkedChoice?.provider === provider.id &&
      (checkedChoice.model === model.id ||
        (!checkedChoice.model && model.default));
    return (
      <MenuOption
        type="button"
        className="h-11 w-full justify-start gap-2 px-2.5 text-(length:--text-ui) font-normal aria-pressed:font-medium md:pointer-fine:h-9"
        data-model-position={position}
        title={model.name}
        aria-pressed={checked}
        onClick={() => select(provider, model)}
      >
        <span className="min-w-0 flex-1 truncate text-left">{model.name}</span>
        {checked && (
          <Check
            className="size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
        )}
      </MenuOption>
    );
  }
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (
      !options.length ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const input = event.target instanceof HTMLInputElement;
    const position =
      event.target instanceof HTMLButtonElement
        ? Number(event.target.dataset.modelPosition)
        : -1;
    const accept = input && searching && event.key === "Enter";
    let next: number;
    if (accept || (!input && event.key === "Home")) next = 0;
    else if (!input && event.key === "End") next = options.length - 1;
    else if (event.key === "ArrowDown") next = (position + 1) % options.length;
    else if (event.key === "ArrowUp")
      next = position < 1 ? options.length - 1 : position - 1;
    else if (event.key === "Tab" && !input && jump.current) {
      next = position + (event.shiftKey ? -1 : 1);
      if (next < 0 || next >= options.length) return;
    } else return;
    const find = () =>
      list.current?.querySelector<HTMLButtonElement>(
        `[data-model-position="${next}"]`,
      );
    let button = find();
    if (button && event.key === "Tab") return;
    // A long jump can address a row outside the mounted range. Publish that
    // window before moving focus, keeping the search field's native keys.
    if (!button && jump.current) {
      flushSync(() => jump.current?.(options[next]));
      button = find();
    }
    if (!button) return;
    event.preventDefault();
    if (accept) return button.click();
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "nearest" });
  }

  function results(content: ReactNode) {
    return (
      <MenuHighlights
        ref={list}
        className="flex min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onKeyDown={navigate}
      >
        {missing && !searching && (
          <p role="alert" className="px-3 py-2 text-xs text-muted-foreground">
            {t("missingModel")}
          </p>
        )}
        {content}
      </MenuHighlights>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain text-(length:--text-ui)">
      <div className="flex shrink-0 items-center gap-1 border-b pr-1 pl-3">
        <Search
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          type="search"
          aria-label={t("search")}
          placeholder={t("search")}
          className="h-11 flex-1 border-0 bg-transparent px-1 text-base focus-visible:ring-0 md:pointer-fine:h-9 md:pointer-fine:text-(length:--text-ui) dark:bg-transparent"
          value={query}
          onKeyDown={navigate}
          onChange={(event) => {
            if (list.current) list.current.scrollTop = 0;
            search(event.target.value);
          }}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-10 md:pointer-fine:size-8"
          aria-label={t("refreshModels")}
          title={t("refreshModels")}
          disabled={loading || !shown.length}
          onClick={refresh}
        >
          {loading ? (
            <LoaderCircle
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
        </Button>
      </div>

      <div className="flex h-[min(42dvh,18rem)] min-h-11 min-w-0 flex-1 basis-auto md:pointer-fine:h-[13.5rem]">
        {agent && draft ? (
          <>
            <div className="flex w-12 shrink-0 flex-col overflow-y-auto overscroll-contain border-r p-1 md:pointer-fine:w-[2.625rem]">
              <MenuHighlights className="flex min-h-10 flex-1 flex-col items-center overflow-y-auto overscroll-contain md:pointer-fine:min-h-8">
                {agents.map((item) => (
                  <MenuOption
                    key={item.id}
                    type="button"
                    aria-label={t("selectAgent", { name: item.name })}
                    title={item.name}
                    aria-pressed={item.id === agent.id && !searching}
                    className="size-10 p-0 aria-pressed:bg-accent md:pointer-fine:size-8 [&_svg]:size-[18px]"
                    onClick={() => {
                      if (list.current) list.current.scrollTop = 0;
                      browse(item.id);
                      setPending(undefined);
                      search("");
                    }}
                  >
                    {item.icon ?? <Bot aria-hidden="true" />}
                  </MenuOption>
                ))}
              </MenuHighlights>
              {!fixed && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="mt-1 size-10 text-muted-foreground aria-expanded:bg-muted md:pointer-fine:size-8"
                        aria-label={t("more")}
                        title={t("more")}
                      />
                    }
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    side="top"
                    align="start"
                    className="w-max max-w-[calc(100vw-1rem)]"
                  >
                    <DropdownMenuItem
                      className="min-h-8 pointer-coarse:min-h-11"
                      onClick={() => select(agent)}
                    >
                      <RotateCcw aria-hidden="true" />
                      {t("providerDefault")}
                    </DropdownMenuItem>
                    {canUseNotes && (
                      <DropdownMenuItem
                        className="min-h-8 pointer-coarse:min-h-11"
                        onClick={() => choose(null)}
                      >
                        <MessageSquareOff aria-hidden="true" />
                        {t("manual")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>

            {rows.length > 64 ? (
              <VirtualModels
                key={JSON.stringify([agent.id, query])}
                catalog={catalog}
                viewport={list}
                jump={jump}
                render={renderRow}
                wrap={results}
              />
            ) : (
              results(
                rows.map((_, index) => (
                  <div key={keys[index]} className="shrink-0">
                    {renderRow(index)}
                  </div>
                )),
              )
            )}
          </>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col items-start justify-center-safe gap-3 overflow-y-auto p-4">
            <p role="status" className="text-muted-foreground">
              {t(
                choice && choice.provider !== notes
                  ? "unavailable"
                  : "noneReady",
                {
                  node: device,
                },
              )}
            </p>
            {canUseNotes && (
              <Button type="button" onClick={() => choose(null)}>
                {t("useManual")}
              </Button>
            )}
            {manage && (
              <Button type="button" variant="outline" onClick={manage}>
                {t("manage")}
              </Button>
            )}
          </div>
        )}
      </div>
      {draft && (
        <ModelControls choice={draft} model={active} onChange={update} />
      )}
      {draft && agent && !!active?.sessionOptions?.length && (
        <div className="max-h-[max(3.75rem,20dvh)] shrink-0 space-y-2 overflow-auto border-t px-3 py-2">
          <ExtraOptions
            agent={agent}
            choice={draft}
            model={active}
            onChange={update}
          />
        </div>
      )}
    </div>
  );
}
