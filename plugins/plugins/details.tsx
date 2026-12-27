import { useTranslation } from "@inf.codes/i18n";
import {
  type Installation,
  navigateTo,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  AppWindow,
  Braces,
  type LucideIcon,
  Settings,
  ShieldCheck,
  Tag,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { PluginMenu } from "./actions";
import { isBuiltin, metadata, search } from "./catalog";
import { type Controls, PluginAction, PluginIcon, Publisher } from "./row";

interface Guide {
  overview: string;
  features: string[];
  steps: string[];
}

function GuideText({ entry }: { entry: Installation }) {
  const { t, i18n } = useTranslation("plugins");
  const guide: Guide | undefined = isBuiltin(entry)
    ? i18n.getResource(i18n.language, "plugins", `guides.${entry.manifest.id}`)
    : undefined;
  if (!guide) return null;
  return (
    <section className="max-w-[72ch] space-y-5 border-t border-input py-5 leading-relaxed text-muted-foreground [&_h2]:mb-1.5 [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:pl-0.5">
      <div>
        <h2>{t("overview")}</h2>
        <p>{guide.overview}</p>
      </div>
      <div>
        <h2>{t("features")}</h2>
        <ul className="list-disc space-y-1 pl-4 marker:text-muted-foreground/70">
          {guide.features.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
      </div>
      <div>
        <h2>{t("howTo")}</h2>
        <ol className="list-decimal space-y-1 pl-4">
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function Capabilities({
  manifest,
  builtin = false,
  permissionsFirst = false,
}: {
  manifest: Installation["manifest"];
  builtin?: boolean;
  permissionsFirst?: boolean;
}) {
  const { t, i18n } = useTranslation("plugins");
  const { pages } = useSettings();
  const { id, slot, calls, methods } = manifest;
  const settings =
    manifest.settings ??
    (builtin ? pages.filter((page) => page.plugin === id) : []);
  const rows: {
    icon: LucideIcon;
    label: string;
    value: ReactNode;
  }[] = [];
  if (slot) {
    const description = builtin ? t(`slots.${id}`, { defaultValue: "" }) : "";
    rows.push({
      icon: AppWindow,
      label: t("slot"),
      value: (
        <>
          {description && <span className="mr-2">{description}</span>}
          <code>{slot}</code>
        </>
      ),
    });
  }
  if (settings.length)
    rows.push({
      icon: Settings,
      label: t("settings"),
      value: settings
        .map((page) => page.title[i18n.language === "ru" ? "ru" : "en"])
        .join(", "),
    });
  if (methods.length)
    rows.push({
      icon: Braces,
      label: t("methods"),
      value: <code>{methods.join(", ")}</code>,
    });
  const permissions = {
    icon: ShieldCheck,
    label: t("permissions"),
    value: calls.length ? (
      <code>{calls.join(", ")}</code>
    ) : (
      t(builtin ? "coreAccess" : "noCalls")
    ),
  };
  if (permissionsFirst) rows.unshift(permissions);
  else rows.push(permissions);

  return (
    <dl className="@container divide-y divide-input overflow-hidden rounded-lg border border-input text-[13px] [&_code]:text-xs">
      {rows.map(({ icon: Icon, label, value }) => (
        <div
          className="grid @min-[25rem]:grid-cols-[12rem_minmax(0,1fr)]"
          key={label}
        >
          <dt className="flex items-center gap-2 bg-foreground/[0.03] px-3 py-2 font-medium @min-[25rem]:border-e @min-[25rem]:border-input">
            <Icon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {label}
          </dt>
          <dd className="self-center px-3 py-2 leading-5 text-muted-foreground">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Related({
  entry,
  entries,
}: {
  entry: Installation;
  entries: readonly Installation[];
}) {
  const { t, i18n } = useTranslation("plugins");
  const [expanded, setExpanded] = useState(false);
  const marketplace = entry.listing?.marketplace;
  if (!marketplace) return null;
  const related = search(
    entries.filter(
      (other) =>
        other.manifest.id !== entry.manifest.id &&
        other.listing?.marketplace === marketplace &&
        isBuiltin(other) === isBuiltin(entry),
    ),
    i18n.language,
    "",
    false,
    { sort: "ascending" },
  );
  if (!related.length) return null;

  return (
    <section className="border-t border-input py-6">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t("related", { name: marketplace })}</h2>
        {related.length > 4 && (
          <Button
            variant="link"
            size="xs"
            className="px-1 text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-11"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {t(expanded ? "showLess" : "showAll")}
          </Button>
        )}
      </div>
      <ul className="divide-y divide-input overflow-hidden rounded-lg border border-input">
        {(expanded ? related : related.slice(0, 4)).map(
          ({ entry, title, description }) => (
            <li key={entry.manifest.id}>
              <Button
                variant="ghost"
                aria-label={t("details", { name: title })}
                onClick={() => navigateTo(`/plugins/${entry.manifest.id}`)}
                className="h-auto w-full justify-start gap-2.5 rounded-none p-2.5 text-left text-[13px] transition-colors focus-visible:ring-inset"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-input bg-foreground/[0.04] text-muted-foreground">
                  <PluginIcon entry={entry} className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{title}</span>
                  <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                    {description}
                  </span>
                </span>
              </Button>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

export function Details({
  entry,
  entries,
  onCategory,
  ...controls
}: Controls & {
  entry: Installation;
  entries: readonly Installation[];
  onCategory: (category: string) => void;
}) {
  const { t, i18n } = useTranslation("plugins");
  const result = { entry, ...metadata(entry, i18n.language) };
  const { title, description, category } = result;
  const { listing, manifest } = entry;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <article className="mx-auto max-w-[52rem] p-5 text-sm leading-5 [overflow-wrap:anywhere] md:px-8 md:py-7">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 max-w-full">
            <h1
              ref={heading}
              tabIndex={-1}
              className="flex items-start gap-2 text-base font-semibold outline-none"
            >
              <PluginIcon
                entry={entry}
                className="mt-1 size-4 shrink-0 text-muted-foreground"
              />
              {title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <Publisher entry={entry} full />
              {category && listing && (
                <Button
                  variant="link"
                  className="h-auto min-w-0 max-w-full gap-1 p-0 text-left text-[13px] font-normal whitespace-normal text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-9"
                  onClick={() => onCategory(category)}
                >
                  <Tag aria-hidden="true" className="size-3" />
                  {category}
                </Button>
              )}
            </div>
          </div>
          <div className="flex min-h-8 items-center gap-3">
            <PluginAction result={result} {...controls} />
            <PluginMenu
              key={`${entry.writer}:${entry.revision}`}
              result={result}
              {...controls}
            />
          </div>
        </header>
        <p className="mt-6 mb-4 max-w-[72ch] font-medium">
          {description || t("local")}
        </p>
        <GuideText entry={entry} />
        <section className="border-t border-input py-6">
          <h2 className="mb-3.5 font-semibold">{t("information")}</h2>
          <dl className="grid grid-cols-2 gap-4 text-[13px] [&_dt]:mb-0.5 [&_dt]:text-[11px] [&_dt]:font-medium [&_dt]:text-muted-foreground">
            <div>
              <dt>{t("version")}</dt>
              <dd>
                <code>{manifest.version}</code>
              </dd>
            </div>
            <div>
              <dt>{t("source")}</dt>
              <dd>{listing?.source ?? t("local")}</dd>
            </div>
            <div>
              <dt>{t("id")}</dt>
              <dd>
                <code>{manifest.id}</code>
              </dd>
            </div>
            <div>
              <dt>{t("state")}</dt>
              <dd>{t(entry.required ? "required" : entry.status)}</dd>
            </div>
          </dl>
          {!entry.required && (
            <p className="mt-3 text-xs text-muted-foreground">{t("hint")}</p>
          )}
        </section>
        <section className="border-t border-input py-6">
          <h2 className="mb-3.5 font-semibold">{t("capabilities")}</h2>
          <Capabilities manifest={manifest} builtin={isBuiltin(entry)} />
        </section>
        <Related entry={entry} entries={entries} />
      </article>
    </main>
  );
}
