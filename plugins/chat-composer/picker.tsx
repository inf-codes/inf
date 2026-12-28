import { useTranslation } from "@inf.codes/i18n";
import type {
  AgentInfo,
  Choice,
  Model,
  ModelSelector,
} from "@inf.codes/plugin-sdk/chat";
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
import { type KeyboardEvent, type Ref, useMemo, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { useCatalog } from "./model-catalog";
import { modelNamespace } from "./model-i18n";
import { AccessNotice, ExtraOptions, ModelControls } from "./model-options";
import { modelChoice, ready, searchModels } from "./models";

export { AccessNotice, modelNamespace };

interface Props extends ModelSelector {
  nodeId: string;
  fixed?: string;
  adjust?: (choice: Choice) => void;
  inputRef?: Ref<HTMLInputElement>;
}

export function Picker({
  nodeId,
  load,
  providers,
  choice,
  choose,
  adjust,
  manage,
  fixed,
  inputRef,
}: Props) {
  const { t } = useTranslation(modelNamespace);
  const computer = useComputers();
  const agents = useMemo(() => providers.filter(ready), [providers]);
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
  const previous =
    pending?.provider === agent?.id && pending
      ? pending
      : choice?.provider === agent?.id
        ? choice
        : null;
  const selected = previous?.model
    ? models?.find((item) => item.id === previous.model)
    : undefined;
  const fallback = models?.find((item) => item.default);
  const active = selected ?? (!previous?.model ? fallback : undefined);
  const missing = !!previous?.model && !!models && !selected;
  const checkedChoice = fixed ? (pending ?? choice) : choice;
  const draft = agent && modelChoice(agent, selected, previous, fallback);
  const groups = useMemo(
    () =>
      shown.map((provider) => {
        const result = entries?.get(provider.id);
        return {
          provider,
          error: result?.error,
          items: result?.models
            ? searchModels(result.models, query, provider)
            : [],
        };
      }),
    [shown, entries, query],
  );

  function select(provider: AgentInfo, model?: Model) {
    const saved = provider.id === agent?.id ? previous : choice;
    const next = modelChoice(
      provider,
      model,
      saved,
      provider.id === agent?.id ? fallback : undefined,
    );
    if (fixed) {
      setPending(next);
      return;
    }
    choose(next);
  }
  function update(next: Choice) {
    if (!agent || missing || !models) return;
    const saved = modelChoice(agent, selected, next, fallback);
    setPending(saved);
    if (!fixed && choice?.provider === agent.id) adjust?.(saved);
  }
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const searchingInput = event.target instanceof HTMLInputElement;
    const accept = searchingInput && searching && event.key === "Enter";
    if (
      !accept &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      (searchingInput || (event.key !== "Home" && event.key !== "End"))
    )
      return;
    const rows = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>(
        "[data-menu-option]:not(:disabled)",
      ) ?? [],
    );
    if (!rows.length) return;
    if (accept) {
      event.preventDefault();
      rows[0].click();
      return;
    }
    const position = rows.indexOf(event.target as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? position + 1
        : event.key === "ArrowUp"
          ? position < 1
            ? rows.length - 1
            : position - 1
          : event.key === "Home"
            ? 0
            : rows.length - 1;
    event.preventDefault();
    rows[next % rows.length].focus({ preventScroll: true });
    rows[next % rows.length].scrollIntoView({ block: "nearest" });
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col text-(length:--text-ui)">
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
          className="h-11 flex-1 border-0 bg-transparent px-1 text-base focus-visible:ring-0 md:h-9 md:text-(length:--text-ui) dark:bg-transparent"
          value={query}
          onKeyDown={navigate}
          onChange={(event) => {
            search(event.target.value);
          }}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-10 md:size-8"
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

      <div className="flex h-[min(42dvh,18rem)] min-h-24 min-w-0 flex-1 basis-auto md:h-[13.5rem]">
        {agent && draft ? (
          <>
            <div className="flex w-12 shrink-0 flex-col border-r p-1 md:w-[2.625rem]">
              <MenuHighlights className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto overscroll-contain">
                {agents.map((item) => (
                  <MenuOption
                    key={item.id}
                    type="button"
                    aria-label={t("selectAgent", { name: item.name })}
                    title={item.name}
                    aria-pressed={item.id === agent.id && !searching}
                    className="size-10 p-0 aria-pressed:bg-accent md:size-8 [&_svg]:size-[18px]"
                    onClick={() => {
                      browse(item.id);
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
                        className="mt-1 size-10 text-muted-foreground aria-expanded:bg-muted md:size-8"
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
                    {choice && (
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

            <MenuHighlights
              ref={list}
              className="flex min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain"
              onKeyDown={navigate}
            >
              {missing && !searching && (
                <p
                  role="alert"
                  className="px-3 py-2 text-xs text-muted-foreground"
                >
                  {t("missingModel")}
                </p>
              )}
              {groups.map(({ provider, error, items }) => {
                if (!error && !items.length) return null;
                return (
                  <div key={provider.id} className="shrink-0">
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
                    {items.map((model) => {
                      const checked =
                        checkedChoice?.provider === provider.id &&
                        (checkedChoice.model === model.id ||
                          (!checkedChoice.model && model.default));
                      return (
                        <MenuOption
                          key={model.id}
                          type="button"
                          className="h-11 w-full justify-start gap-2 px-2.5 text-(length:--text-ui) font-normal aria-pressed:font-medium md:h-9"
                          title={model.name}
                          aria-pressed={checked}
                          onClick={() => select(provider, model)}
                        >
                          <span className="min-w-0 flex-1 truncate text-left">
                            {model.name}
                          </span>
                          {checked && (
                            <Check
                              className="size-3.5 text-muted-foreground"
                              aria-hidden="true"
                            />
                          )}
                        </MenuOption>
                      );
                    })}
                  </div>
                );
              })}
              {loading && groups.every((group) => !group.items.length) && (
                <p
                  role="status"
                  className="px-3 py-2 text-xs text-muted-foreground"
                >
                  {t("loadingModels")}
                </p>
              )}
              {!loading &&
                groups.every((row) => !row.items.length && !row.error) && (
                  <p role="status" className="px-3 py-2 text-muted-foreground">
                    {t(searching ? "noMatches" : "emptyModels")}
                  </p>
                )}
              {!searching && !loading && (!models?.length || fixed) && (
                <MenuOption
                  type="button"
                  className="w-full justify-start text-(length:--text-ui)"
                  onClick={() => select(agent)}
                >
                  {t("providerDefault")}
                </MenuOption>
              )}
            </MenuHighlights>
          </>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col items-start justify-center gap-3 overflow-y-auto p-4">
            <p role="status" className="text-muted-foreground">
              {t(choice ? "unavailable" : "noneReady", {
                node: computer(nodeId).label,
              })}
            </p>
            {choice && (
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
      {fixed && draft && agent && (
        <>
          <div className="space-y-2 py-2">
            <ExtraOptions
              agent={agent}
              choice={draft}
              model={active}
              onChange={update}
            />
          </div>
          <Button
            type="button"
            className="mt-2 h-10 sm:h-8"
            disabled={loading || (!!previous?.model && !selected)}
            onClick={() => choose(draft)}
          >
            {t("useDefault")}
          </Button>
        </>
      )}
    </div>
  );
}
