import { useTranslation } from "@inf.codes/i18n";
import {
  type Installation,
  navigateTo,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  AppWindow,
  ArrowUpRight,
  Braces,
  CodeXml,
  type IconComponent,
  Settings,
  ShieldCheck,
  Tag,
  TriangleAlert,
} from "@inf.codes/ui/components/icons";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { PluginMenu } from "./actions";
import {
  type CatalogEntry,
  isBuiltin,
  metadata,
  repository,
  search,
} from "./catalog";
import { type Controls, PluginAction, PluginIcon, Publisher } from "./row";
import { BuiltinScreens, CommunityScreens } from "./screenshots";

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
    <section className="ui-card space-y-5 p-4 leading-relaxed sm:p-5 text-muted-foreground [&_h2]:mb-1.5 [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:pl-0.5">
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
    icon: IconComponent;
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
    <dl className="@container ui-card divide-y overflow-hidden text-(length:--text-ui) [&_code]:text-xs">
      {rows.map(({ icon: Icon, label, value }) => (
        <div
          className="grid @min-[25rem]:grid-cols-[12rem_minmax(0,1fr)]"
          key={label}
        >
          <dt className="flex items-center gap-2 bg-foreground/[0.03] px-4 py-3 font-medium @min-[25rem]:border-e @min-[25rem]:border-input">
            <Icon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {label}
          </dt>
          <dd className="self-center px-4 py-3 leading-5 text-muted-foreground">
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
  entry: CatalogEntry;
  entries: readonly CatalogEntry[];
}) {
  const { t, i18n } = useTranslation("plugins");
  const [expanded, setExpanded] = useState(false);
  const marketplace = entry.listing?.marketplace;
  if (!marketplace) return null;
  const owner = repository(entry)?.owner;
  const related = search(
    entries.filter(
      (other) =>
        other.manifest.id !== entry.manifest.id &&
        other.listing?.marketplace === marketplace &&
        repository(other)?.owner.toLowerCase() === owner?.toLowerCase() &&
        isBuiltin(other) === isBuiltin(entry),
    ),
    i18n.language,
    "",
    false,
    { sort: "ascending" },
  );
  if (!related.length) return null;

  return (
    <section className="mt-6">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="ui-heading">
          {t("related", { name: owner ?? marketplace })}
        </h2>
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
      <ul className="ui-card divide-y overflow-hidden">
        {(expanded ? related : related.slice(0, 4)).map(
          ({ entry, title, description }) => (
            <li key={entry.manifest.id}>
              <Button
                variant="ghost"
                aria-label={t("details", { name: title })}
                onClick={() => navigateTo(`/plugins/${entry.manifest.id}`)}
                className="h-auto w-full justify-start gap-2.5 rounded-none p-2.5 text-left text-(length:--text-ui) transition-colors focus-visible:ring-inset"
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
  children,
  onCategory,
  ...controls
}: Controls & {
  entry: CatalogEntry;
  entries: readonly CatalogEntry[];
  children?: ReactNode;
  onCategory: (category: string) => void;
}) {
  const { t, i18n } = useTranslation("plugins");
  const result = { entry, ...metadata(entry, i18n.language) };
  const { title, description, category } = result;
  const { listing, manifest, offer } = entry;
  const repo = repository(entry);
  const approved = "digest" in entry;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <article className="ui-reveal mx-auto max-w-3xl p-4 text-sm leading-5 [overflow-wrap:anywhere] sm:p-6 lg:p-10">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 max-w-full">
            <h1
              ref={heading}
              tabIndex={-1}
              className="ui-title flex items-center gap-3 outline-none"
            >
              <PluginIcon entry={entry} className="size-6 shrink-0" />
              {title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-(length:--text-ui)">
              <Publisher entry={entry} full />
              {category && listing && (
                <Button
                  variant="link"
                  className="h-auto min-w-0 max-w-full gap-1 p-0 text-left text-(length:--text-ui) font-normal whitespace-normal text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-9"
                  onClick={() => onCategory(category)}
                >
                  <Tag aria-hidden="true" className="size-3" />
                  {category}
                </Button>
              )}
              {repo && (
                <a
                  href={repo.code}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-w-0 items-center gap-1 rounded-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                >
                  <CodeXml aria-hidden="true" className="size-3.5 shrink-0" />
                  {t("sourceCode")}
                  {offer &&
                    offer.version !== manifest.version &&
                    ` ${offer.version}`}
                  <ArrowUpRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                </a>
              )}
            </div>
          </div>
          {approved ? (
            <div className="flex min-h-8 items-center gap-3">
              <PluginAction result={result} {...controls} />
              <PluginMenu
                key={`${entry.writer}:${entry.revision}`}
                result={result}
                {...controls}
              />
            </div>
          ) : (
            children
          )}
        </header>
        <p className="mt-5 mb-6 max-w-[72ch] text-base leading-6">
          {description || t("local")}
        </p>
        {!isBuiltin(entry) && (
          <p
            role="note"
            className="mb-6 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.07] p-3 text-(length:--text-ui) leading-5"
          >
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
              aria-hidden="true"
            />
            {t("community.warning")}
          </p>
        )}
        {approved && children && offer && (
          <div className="ui-card mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="font-medium">
              {t("community.update", { version: offer.version })}
            </p>
            {children}
          </div>
        )}
        {isBuiltin(entry) && <BuiltinScreens id={manifest.id} />}
        {offer && <CommunityScreens key={offer.source} offer={offer} />}
        {approved && <GuideText entry={entry} />}
        <section className="mt-6">
          <h2 className="ui-heading mb-3">{t("information")}</h2>
          <dl className="ui-card grid grid-cols-2 gap-4 p-4 text-(length:--text-ui) [&_dt]:mb-0.5 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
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
          {approved && !entry.required && (
            <p className="mt-3 text-xs text-muted-foreground">{t("hint")}</p>
          )}
        </section>
        {approved && (
          <section className="mt-6">
            <h2 className="ui-heading mb-3">{t("capabilities")}</h2>
            <Capabilities
              manifest={entry.manifest}
              builtin={isBuiltin(entry)}
            />
          </section>
        )}
        <Related entry={entry} entries={entries} />
      </article>
    </main>
  );
}
