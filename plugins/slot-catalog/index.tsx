import { useTranslation } from "@inf.codes/i18n";
import type { Plugin } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Check, Copy, MapPinned, Search } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import { useEffect, useRef, useState } from "react";
import { ActivityButton } from "../workbench/activity";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { inventory, markers } from "./model";

const filters = ["all", "public", "mounted"] as const;

function Directory() {
  const { t, i18n } = useTranslation("slot-catalog");
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const [query, setQuery] = useState("");
  const [copy, setCopy] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const slots = i18n.language === "ru" ? ru.slots : en.slots;
  const [rows, setRows] = useState(() =>
    inventory(slots, markers(), t("dynamic")),
  );

  useEffect(() => {
    const refresh = () => setRows(inventory(slots, markers(), t("dynamic")));
    refresh();
    const observer = new MutationObserver((changes) => {
      if (
        changes.some(
          (change) =>
            change.type === "attributes" ||
            [...change.addedNodes, ...change.removedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches("[data-inf-slot]") ||
                  node.querySelector("[data-inf-slot]")),
            ),
        )
      )
        refresh();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-contributors", "data-inf-slot", "data-builtin"],
    });
    return () => observer.disconnect();
  }, [slots, t]);

  useEffect(() => {
    if (!copy) return;
    const timeout = setTimeout(() => setCopy(undefined), 1800);
    return () => clearTimeout(timeout);
  }, [copy]);

  const needle = query.trim().toLowerCase();
  const results = rows.filter(
    ({ name, description, contributors, count, access }) =>
      (filter !== "public" || access === "public") &&
      (filter !== "mounted" || count > 0) &&
      [name, description, ...contributors].some((value) =>
        value.toLowerCase().includes(needle),
      ),
  );

  return (
    <DialogContent
      closeLabel={t("close")}
      className="flex h-[min(42rem,calc(100dvh-2rem))] flex-col gap-3 overflow-hidden p-4 sm:max-w-xl sm:p-5"
    >
      <DialogHeader className="gap-1 pr-7">
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <div className="relative">
        <Search
          className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          className="h-10 pl-9"
          aria-label={t("search")}
          placeholder={t("search")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            list.current?.scrollTo(0, 0);
          }}
        />
      </div>
      <div className="flex items-center gap-1">
        {filters.map((key) => (
          <Button
            key={key}
            size="sm"
            variant={filter === key ? "secondary" : "ghost"}
            aria-pressed={filter === key}
            className="h-9 px-2 text-xs"
            onClick={() => {
              setFilter(key);
              list.current?.scrollTo(0, 0);
            }}
          >
            {t(key)}
          </Button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {results.length}
        </span>
      </div>
      <ul
        ref={list}
        className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain border-t"
      >
        {results.length === 0 && (
          <li className="py-8 text-center text-muted-foreground">
            {t("empty")}
          </li>
        )}
        {results.map(({ name, description, access, count, contributors }) => (
          <li key={name} className="flex items-start gap-2 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <code className="select-all text-[13px] font-semibold [overflow-wrap:anywhere]">
                  {name}
                </code>
                {access !== "public" && (
                  <span className="rounded border px-1.5 text-xs text-muted-foreground">
                    {t(access)}
                  </span>
                )}
              </div>
              <p className="text-[13px] text-muted-foreground">{description}</p>
              {count > 0 && (
                <p className="text-xs [overflow-wrap:anywhere]">
                  <StatusDot
                    active
                    className="mr-1.5 align-middle text-emerald-500"
                  />
                  {t("mounted")}
                  {count > 1 && ` ×${count}`}
                  {contributors.size > 0 && (
                    <span className="text-muted-foreground">
                      {" "}
                      · {[...contributors].join(", ")}
                    </span>
                  )}
                </p>
              )}
            </div>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("copy", { name })}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(name);
                  setCopy(name);
                } catch {
                  setCopy("!");
                }
              }}
            >
              {copy === name ? <Check /> : <Copy />}
            </Button>
          </li>
        ))}
      </ul>
      <span role="status" className={copy === "!" ? "text-xs" : "sr-only"}>
        {copy && t(copy === "!" ? "failed" : "copied")}
      </span>
    </DialogContent>
  );
}

function Catalog() {
  const { t } = useTranslation("slot-catalog");
  const [open, setOpen] = useState(false);
  return (
    <>
      <ActivityButton
        label={t("title")}
        icon={MapPinned}
        active={open}
        onClick={() => setOpen(true)}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <Directory />}
      </Dialog>
    </>
  );
}

export default {
  id: "slot-catalog",
  slot: "activityBar",
  optional: true,
  inspectSlots: true,
  Component: Catalog,
} satisfies Plugin;
