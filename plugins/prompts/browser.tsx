import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Archive, ArchiveRestore, Plus, Search } from "lucide-react";
import { useState } from "react";
import { type PromptRow, search } from "./model";

interface BrowserProps {
  rows: PromptRow[];
  choose: (row: PromptRow) => void;
  manage?: {
    locked: boolean;
    archived: boolean;
    setArchived: (value: boolean) => void;
    archive: (row: PromptRow) => void;
    create?: () => void;
  };
}

export function Browser({ rows, choose, manage }: BrowserProps) {
  const { t } = useTranslation("prompts");
  const [query, setQuery] = useState("");
  const archived = manage?.archived ?? false;
  const matches = search(rows, query, archived);
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  const empty = query.trim()
    ? "noMatches"
    : archived
      ? "archiveEmpty"
      : manage
        ? "empty"
        : "pickerEmpty";

  return (
    <>
      <div className="relative shrink-0">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          aria-label={t("search")}
          placeholder={t("search")}
          value={query}
          className="h-10 pl-9 sm:h-9"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              matches.length === 1 &&
              !manage?.locked
            ) {
              event.preventDefault();
              if (!event.repeat) choose(matches[0]);
            }
          }}
        />
      </div>
      {!matches.length ? (
        <p
          role="status"
          className="px-2 py-7 text-center text-sm text-muted-foreground"
        >
          {t(empty)}
        </p>
      ) : (
        <ul className="-mx-2 max-h-[50dvh] min-h-24 space-y-0.5 overflow-y-auto overscroll-contain px-1">
          {matches.map((row) => {
            const { item, nodeId, online, key } = row;
            const name = { name: item.title, node: nodeId };
            const action = t(archived ? "restore" : "archive", name);
            return (
              <li key={key} className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => choose(row)}
                  className="h-auto min-h-11 min-w-0 flex-1 flex-col items-stretch gap-1 px-2 py-2 text-left whitespace-normal transition-colors hover:bg-accent"
                  disabled={manage?.locked}
                  aria-label={t(manage ? "editNamed" : "insertNamed", name)}
                >
                  <span
                    dir="auto"
                    className="line-clamp-1 text-sm font-medium [overflow-wrap:anywhere]"
                  >
                    {item.title}
                  </span>
                  <span
                    dir="auto"
                    className="line-clamp-2 text-[13px] leading-5 font-normal text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    {item.text}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
                    {nodeId}
                    {!online && ` · ${t("offline")}`}
                  </span>
                </Button>
                {manage && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-10 text-muted-foreground transition-colors sm:size-8"
                    aria-label={action}
                    title={action}
                    disabled={manage.locked || !online}
                    onClick={() => manage.archive(row)}
                  >
                    <ArchiveIcon aria-hidden="true" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {manage && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3">
          <Button
            type="button"
            variant={archived ? "secondary" : "ghost"}
            className="min-h-10 sm:min-h-8"
            aria-pressed={archived}
            onClick={() => manage.setArchived(!archived)}
          >
            <Archive data-icon="inline-start" aria-hidden="true" />
            {t("archiveTab")}
          </Button>
          <Button
            type="button"
            disabled={manage.locked || !manage.create}
            onClick={manage.create}
            className="min-h-10 sm:min-h-8"
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("create")}
          </Button>
        </div>
      )}
    </>
  );
}
