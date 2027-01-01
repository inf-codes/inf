import app from "@iconify-icons/ph/app-window";
import back from "@iconify-icons/ph/arrow-left";
import external from "@iconify-icons/ph/arrow-up-right";
import sort from "@iconify-icons/ph/arrows-down-up";
import source from "@iconify-icons/ph/code";
import folder from "@iconify-icons/ph/folder-plus";
import gear from "@iconify-icons/ph/gear";
import lock from "@iconify-icons/ph/lock-key";
import search from "@iconify-icons/ph/magnifying-glass";
import shield from "@iconify-icons/ph/shield-check";
import sliders from "@iconify-icons/ph/sliders-horizontal";
import tag from "@iconify-icons/ph/tag";
import x from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { Input } from "@inf.codes/ui/components/input";
import { Switch } from "@inf.codes/ui/components/switch";
import { Icon, useI18n } from "@inf.codes/ui-runtime";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { type Entry, type Filters, sorts } from "./catalog";
import { PluginIcon } from "./previews";
import { Screenshots } from "./screenshots";

export function Toolbar({
  filters,
  update,
  categories,
  input,
  check,
  busy,
  installFolder,
  installing,
}: {
  filters: Filters;
  update(next: Partial<Filters>): void;
  categories: string[];
  input: RefObject<HTMLInputElement | null>;
  check(): void;
  busy: boolean;
  installFolder?(): void;
  installing?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
        <div className="relative col-span-2 min-w-0 flex-1 md:min-w-44">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground">
            <Icon glyph={search} />
          </span>
          <Input
            ref={input}
            type="search"
            id="plugin-search"
            aria-label={tr("Search plugins")}
            placeholder={tr("Search plugins")}
            value={filters.query}
            onChange={(event) => update({ query: event.target.value })}
            className="h-11 bg-card pl-9 focus-visible:border-ring/50 focus-visible:ring-1 focus-visible:ring-ring/20 md:h-9 md:text-(length:--text-ui) pointer-coarse:min-h-11"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={tr("Filter plugins")}
            render={
              <Button
                variant="outline"
                className="h-9 min-w-0 gap-2 bg-card pointer-coarse:min-h-11"
              />
            }
          >
            <Icon glyph={sliders} />
            <span className="truncate">
              {filters.category ? tr(filters.category) : tr("Category")}
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-52">
            <DropdownMenuCheckboxItem
              closeOnClick
              checked={filters.installed}
              onCheckedChange={(installed) => update({ installed })}
            >
              {tr("Installed only")}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={filters.category}
              onValueChange={(category) =>
                update({ category: String(category) })
              }
            >
              {["", ...categories].map((name) => (
                <DropdownMenuRadioItem closeOnClick key={name} value={name}>
                  {name ? tr(name) : tr("All categories")}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={tr("Sort plugins")}
            render={
              <Button
                variant="outline"
                className="h-9 min-w-0 gap-2 bg-card pointer-coarse:min-h-11"
              />
            }
          >
            <Icon glyph={sort} />
            <span className="truncate">
              {filters.sort === "Default" ? tr("Sort") : tr(filters.sort)}
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-48">
            <DropdownMenuRadioGroup
              value={filters.sort}
              onValueChange={(next) =>
                update({ sort: next as Filters["sort"] })
              }
            >
              {sorts.map((name) => (
                <DropdownMenuRadioItem closeOnClick key={name} value={name}>
                  {tr(name)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          className="col-span-2 h-9 bg-card pointer-coarse:min-h-11"
          variant="outline"
          disabled={busy}
          onClick={check}
        >
          {tr("Check for updates")}
        </Button>
        {installFolder && (
          <Button
            type="button"
            className="col-span-2 h-9 gap-2 pointer-coarse:min-h-11"
            disabled={busy}
            aria-busy={installing}
            aria-label={tr("Install from folder")}
            onClick={installFolder}
          >
            <Icon glyph={folder} />
            {installing ? tr("Installing…") : tr("Install from folder")}
          </Button>
        )}
      </div>
      {filters.installed && (
        <Button
          aria-label={tr("Show all plugins")}
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={() => update({ installed: false })}
        >
          {tr("Installed only")} <Icon glyph={x} size={14} />
        </Button>
      )}
    </>
  );
}

export type Action = "toggle" | "update" | "rollback" | "install";
export type Controls = {
  remote?: boolean;
  openUpdates?: () => void;
  busy: boolean;
  stale?: boolean;
  change(entry: Entry, action: Action): void;
  open(entry: Entry): void;
};
function Compatibility({
  entry,
  controls,
}: {
  entry: Entry;
  controls: Controls;
}) {
  const { t: tr } = useI18n("ui");
  const requirement = entry.blocked;
  if (!requirement)
    return entry.waiting ? (
      <p className="text-xs text-muted-foreground">
        {tr("Update queued until this plugin finishes its work.")}
      </p>
    ) : null;
  const remote = requirement.target === "computer" && controls.remote;
  const device = remote ? tr("the selected computer") : tr("this device");
  return (
    <div className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs leading-5">
      <p className="font-medium">
        {entry.installed
          ? tr("Update {version}", { version: requirement.version })
          : tr("This plugin")}{" "}
        {tr("requires")}{" "}
        {requirement.minimum
          ? tr("Inf {version} or later", { version: requirement.minimum })
          : tr("a newer version of Inf")}
        .
      </p>
      <p className="text-muted-foreground">
        {tr("Update Inf on")} {device}
        {requirement.current
          ? " " + tr("(currently {version})", { version: requirement.current })
          : ""}
        .
      </p>
      {entry.installed && (
        <p className="text-muted-foreground">
          {tr("Version")} {entry.version} {tr("remains installed.")}
        </p>
      )}
      {!remote && controls.openUpdates && (
        <Button
          variant="outline"
          size="sm"
          className="relative z-20 mt-2 gap-1.5 text-xs"
          onClick={controls.openUpdates}
        >
          <Icon glyph={gear} size={14} />
          {tr("Open update settings")}
        </Button>
      )}
    </div>
  );
}

function Actions({ entry, controls }: { entry: Entry; controls: Controls }) {
  const { t: tr } = useI18n("ui");
  if (entry.kind === "Repository" || (entry.blocked && !entry.installed))
    return null;
  const { offer, view, installed, enabled, required, id } = entry;
  const { change } = controls;
  const busy = controls.busy || (!!offer && controls.stale);
  const rollback = view?.rollback ?? offer?.rollback;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs [&>button]:relative [&>button]:z-20">
      {(view?.restore || rollback) && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => change(entry, "rollback")}
        >
          {tr("Roll back")}
        </Button>
      )}
      {view?.candidate && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => change(entry, installed ? "update" : "install")}
        >
          {installed
            ? tr("Update to {version}", { version: view.candidate.version })
            : tr("Install")}
        </Button>
      )}
      {offer &&
        (!installed || (enabled && entry.version !== offer.version)) && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => change(entry, "install")}
          >
            {installed ? tr("Update") : tr("Install")}
          </Button>
        )}
      {required ? (
        <span
          className="inline-flex items-center gap-1 text-muted-foreground"
          title={tr("Required")}
        >
          <Icon glyph={lock} size={13} />
          {tr(entry.source)}
        </span>
      ) : (
        installed && (
          <Switch
            checked={enabled}
            disabled={busy || view?.immutable}
            aria-label={
              enabled ? tr("Disable {id}", { id }) : tr("Enable {id}", { id })
            }
            onCheckedChange={() => change(entry, "toggle")}
          />
        )
      )}
    </div>
  );
}

function Publisher({ entry }: { entry: Entry }) {
  if (!entry.publisher) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {(entry.source === "Built-in" || entry.source === "Official") && (
        <span className="grid size-[18px] shrink-0 place-items-center rounded-full bg-foreground text-background">
          <span className="wb-logo block h-2 w-3.5" />
        </span>
      )}
      <span className="truncate">{entry.publisher}</span>
    </span>
  );
}

function SourceLink({ url }: { url: string }) {
  const { t: tr } = useI18n("ui");
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="relative z-20 inline-flex min-w-0 items-center gap-1 rounded-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      <Icon glyph={source} size={14} />
      {tr("Source code")} <Icon glyph={external} size={14} />
    </a>
  );
}

function Permissions({
  entry,
  summary = false,
}: {
  entry: Entry;
  summary?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  if (entry.kind === "Repository" || (entry.blocked && !entry.installed))
    return null;
  const after = entry.view?.candidate?.permissions ?? entry.offer?.permissions;
  const serverAfter = entry.view?.candidate?.serverPermissions;
  const rollback = entry.view?.rollback ?? entry.offer?.rollback;
  const previous = rollback && summary && (
    <Grant
      action={
        rollback.version
          ? tr("Rollback to {version}", { version: rollback.version })
          : entry.view?.bundled
            ? tr("Restore bundled version")
            : tr("Undo installation")
      }
      permissions={rollback.permissions}
      server={entry.view?.rollback?.serverPermissions}
    />
  );
  if (
    !after ||
    (entry.installed &&
      !entry.view?.candidate &&
      entry.version === entry.offer?.version) ||
    (!summary &&
      after.join() === entry.permissions.join() &&
      serverAfter?.join() === entry.serverPermissions?.join())
  )
    return previous || null;
  return (
    <>
      {previous}
      <Grant
        action={entry.installed ? tr("Update") : tr("Install")}
        permissions={after}
        server={serverAfter}
      />
    </>
  );
}

function Grant({
  action,
  permissions,
  server,
}: {
  action: string;
  permissions: string[];
  server?: string[];
}) {
  const { t: tr } = useI18n("ui");
  return (
    <p className="wrap-anywhere text-xs text-muted-foreground">
      {server ? (
        <>
          <strong>{action}</strong>
          <span className="block">
            {tr("Interface ·")}{" "}
            {permissions.join(" · ") || tr("No permissions")}
          </span>
          <span className="block">
            {tr("Server ·")} {server.join(" · ") || tr("No permissions")}
          </span>
        </>
      ) : permissions.length ? (
        tr("{action} grants {permissions}", {
          action,
          permissions: permissions.join(" · "),
        })
      ) : (
        tr("No permissions")
      )}
    </p>
  );
}

export function Collection({
  label,
  items,
  controls,
  compact,
}: {
  label: string;
  items: Entry[];
  controls: Controls;
  compact: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [expanded, expand] = useState(false);
  const preview = compact && items.length > 6;
  return (
    <section aria-label={tr(label)}>
      <div className="mb-3 flex min-h-7 items-center justify-between gap-2">
        <h2 className="ui-heading m-0 min-w-0 wrap-anywhere max-[380px]:text-sm">
          {tr(label)}
        </h2>
        {preview && (
          <Button
            variant="link"
            size="xs"
            className="text-muted-foreground"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            {expanded ? tr("Show less") : tr("Show all")}
          </Button>
        )}
      </div>
      <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 @min-[35rem]:grid-cols-2 @min-[54rem]:grid-cols-3">
        {(preview && !expanded ? items.slice(0, 6) : items).map((entry) => (
          <li
            key={entry.id}
            className="ui-card group/plugin relative isolate flex min-w-0 flex-col gap-3 p-4 transition-colors has-[:focus-visible]:border-foreground/40 hover:border-foreground/25"
          >
            <h3 className="m-0 flex min-w-0 items-center gap-3 text-(length:--text-message) font-semibold tracking-tight">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-foreground/[0.07] motion-safe:transition-transform motion-safe:group-hover/plugin:scale-105">
                <PluginIcon entry={entry} size={18} />
              </span>
              <button
                type="button"
                id={`plugin-card-${entry.id}`}
                aria-label={tr("Details for {title}", { title: entry.title })}
                className="min-w-0 cursor-pointer truncate text-left outline-none focus-visible:[&>span]:ring-2 focus-visible:[&>span]:ring-ring"
                onClick={() => controls.open(entry)}
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-0 z-10 rounded-2xl"
                />
                {entry.title}
              </button>
            </h3>
            <p className="line-clamp-3 min-h-10 wrap-anywhere text-[13px] leading-5 text-muted-foreground">
              {entry.description}
            </p>
            <Compatibility entry={entry} controls={controls} />
            <Permissions entry={entry} summary />
            <div className="mt-auto flex min-h-8 flex-wrap items-center justify-between gap-2 pt-1">
              <Publisher entry={entry} />
              {entry.kind === "Repository" ? (
                <span className="text-xs">
                  <SourceLink url={entry.repository} />
                </span>
              ) : (
                <Actions entry={entry} controls={controls} />
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Related({ items, controls }: { items: Entry[]; controls: Controls }) {
  const { t: tr } = useI18n("ui");
  const [expanded, expand] = useState(false);
  if (!items.length) return null;
  return (
    <section className="mt-6">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="ui-heading">
          {tr("More from")} {items[0].publisher}
        </h2>
        {items.length > 4 && (
          <Button
            variant="link"
            size="xs"
            className="px-1 text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-11"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            {expanded ? tr("Show less") : tr("Show all")}
          </Button>
        )}
      </div>
      <ul className="ui-card m-0 list-none divide-y divide-border border-border overflow-hidden p-0">
        {(expanded ? items : items.slice(0, 4)).map((item) => (
          <li key={item.id}>
            <Button
              variant="ghost"
              aria-label={tr("Details for {title}", { title: item.title })}
              onClick={() => controls.open(item)}
              className="h-auto w-full justify-start gap-2.5 rounded-none p-2.5 text-left text-(length:--text-ui) transition-colors focus-visible:ring-inset"
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-input bg-foreground/[0.04] text-muted-foreground">
                <PluginIcon entry={item} size={20} />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">
                  {item.title}
                </span>
                <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                  {item.description}
                </span>
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Capabilities({ entry }: { entry: Entry }) {
  const { t: tr } = useI18n("ui");
  if (entry.kind === "Repository") return null;
  const permissionRow = (label: string, values: string[]) => ({
    icon: shield,
    label,
    value: values.length ? (
      <code>{values.join(", ")}</code>
    ) : (
      tr("No permissions")
    ),
  });
  const rows = [
    { icon: app, label: "Runs in", value: tr(entry.kind) },
    ...(entry.view?.isolated
      ? [
          {
            icon: shield,
            label: "Isolation",
            value: tr("Unsigned folder plugin · Isolated interface"),
          },
        ]
      : []),
    ...(entry.view?.requires.slots?.length
      ? [
          {
            icon: gear,
            label: "Slots",
            value: <code>{entry.view.requires.slots.join(", ")}</code>,
          },
        ]
      : []),
    ...(entry.serverPermissions
      ? [
          permissionRow("Interface permissions", entry.permissions),
          permissionRow("Server permissions", entry.serverPermissions),
        ]
      : [permissionRow("Permissions", entry.permissions)]),
  ];
  return (
    <dl className="@container ui-card divide-y divide-border border-border overflow-hidden text-(length:--text-ui) [&_code]:text-xs">
      {rows.map(({ icon, label, value }) => (
        <div
          key={label}
          className="grid @min-[25rem]:grid-cols-[12rem_minmax(0,1fr)]"
        >
          <dt className="flex items-center gap-2 bg-foreground/[0.03] px-4 py-3 font-medium @min-[25rem]:border-e @min-[25rem]:border-input">
            <span className="shrink-0 text-muted-foreground">
              <Icon glyph={icon} size={14} />
            </span>
            {tr(label)}
          </dt>
          <dd className="m-0 self-center px-4 py-3 leading-5 text-muted-foreground">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export function Details({
  entry,
  related,
  controls,
  backToList,
  category,
}: {
  entry: Entry;
  related: Entry[];
  controls: Controls;
  backToList(): void;
  category(): void;
}) {
  const { t: tr } = useI18n("ui");
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const repo = entry.repository;
  return (
    <main
      aria-label={entry.title}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain [container-type:size]"
    >
      <article className="ui-reveal mx-auto max-w-3xl p-4 text-sm leading-5 [overflow-wrap:anywhere] sm:p-6 lg:p-10">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 max-w-full">
            <h1
              ref={heading}
              tabIndex={-1}
              className="ui-title flex items-center gap-3 outline-none"
            >
              <PluginIcon entry={entry} size={24} />
              {entry.title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-(length:--text-ui)">
              <Publisher entry={entry} />
              <Button
                variant="link"
                className="h-auto min-w-0 max-w-full gap-1 p-0 text-left text-(length:--text-ui) font-normal whitespace-normal text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-9"
                onClick={category}
              >
                <Icon glyph={tag} size={12} />
                {tr(entry.category)}
              </Button>
              {repo ? (
                <SourceLink url={repo} />
              ) : (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Icon glyph={source} size={14} />
                  {tr(entry.source)}
                </span>
              )}
              {entry.readme && (
                <a
                  className="inline-flex items-center gap-1 text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  href={entry.readme}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  README <Icon glyph={external} size={14} />
                </a>
              )}
            </div>
          </div>
          {entry.kind !== "Repository" && (
            <div className="flex min-h-8 flex-wrap items-center gap-3">
              <Permissions entry={entry} summary />
              <Actions entry={entry} controls={controls} />
            </div>
          )}
        </header>
        <p className="mt-5 mb-6 max-w-[72ch] text-base leading-6">
          {entry.description}
        </p>
        <Compatibility entry={entry} controls={controls} />
        <Screenshots entry={entry} />
        {entry.usage && (
          <section className="ui-card border-border space-y-3 p-4 leading-relaxed text-muted-foreground sm:p-5">
            <div>
              <h2 className="mb-1.5 text-sm font-semibold text-foreground">
                {tr("How to use")}
              </h2>
              <p>{entry.usage}</p>
            </div>
          </section>
        )}
        <section className="mt-6">
          <h2 className="ui-heading mb-3">{tr("Information")}</h2>
          <dl className="ui-card grid border-border [&_dd]:m-0 grid-cols-2 gap-4 p-4 text-(length:--text-ui) [&_dt]:mb-0.5 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
            {entry.version && (
              <div>
                <dt>{tr("Version")}</dt>
                <dd>
                  <code>{entry.version}</code>
                </dd>
              </div>
            )}
            {entry.kind === "Repository" && entry.permissions && (
              <div className="col-span-2">
                <dt>
                  {entry.viewPermissions
                    ? tr("Declared server permissions")
                    : tr("Declared permissions")}
                </dt>
                <dd>
                  <code>
                    {entry.permissions.join(", ") || tr("No permissions")}
                  </code>
                </dd>
              </div>
            )}
            {entry.kind === "Repository" && entry.viewPermissions && (
              <div className="col-span-2">
                <dt>{tr("Declared interface permissions")}</dt>
                <dd>
                  <code>
                    {entry.viewPermissions.join(", ") || tr("No permissions")}
                  </code>
                </dd>
              </div>
            )}
            <div>
              <dt>{tr("Source")}</dt>
              <dd>{tr(entry.source)}</dd>
            </div>
            <div>
              <dt>ID</dt>
              <dd>
                <code>{entry.id}</code>
              </dd>
            </div>
            {entry.kind !== "Repository" && (
              <div>
                <dt>{tr("State")}</dt>
                <dd>
                  {entry.blocked && !entry.installed
                    ? tr("Update required")
                    : entry.required
                      ? tr("Required")
                      : !entry.installed
                        ? tr("Available")
                        : entry.enabled
                          ? tr("Enabled")
                          : tr("Disabled")}
                </dd>
              </div>
            )}
            {repo && (
              <div className="col-span-2">
                <dt>{tr("Repository")}</dt>
                <dd>
                  <code>{repo}</code>
                </dd>
              </div>
            )}
            {entry.commit && (
              <div className="col-span-2">
                <dt>{tr("Commit")}</dt>
                <dd>
                  <code>{entry.commit}</code>
                </dd>
              </div>
            )}
          </dl>
        </section>
        {entry.kind !== "Repository" && (!entry.blocked || entry.installed) && (
          <section className="mt-6">
            <h2 className="ui-heading mb-3">{tr("Capabilities")}</h2>
            <Capabilities entry={entry} />
            <p className="mt-3 text-xs text-muted-foreground">
              {tr(
                "Installing or updating a plugin grants all listed permissions.",
              )}
            </p>
            <Permissions entry={entry} />
          </section>
        )}
        <Related items={related} controls={controls} />
        <Button
          variant="ghost"
          size="sm"
          className="mt-6 -ml-2 gap-2 text-muted-foreground"
          onClick={backToList}
        >
          <Icon glyph={back} size={16} />
          {tr("Back to plugins")}
        </Button>
      </article>
    </main>
  );
}
