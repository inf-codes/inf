import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { useState } from "react";
import { useReplyBlock } from "../chat-renderer/response";
import { useChatComposer } from "../chats/model";
import {
  changeTheme,
  namedThemes,
  readLibrary,
  sameTheme,
  themeError,
} from "./library";
import { type NamedTheme, palette, validTheme } from "./palette";
import { Preview } from "./preview";
import { selectCustom, useSelection } from "./theme";

function suggestion(body: string) {
  if (body.length > 2048) return;
  try {
    const theme: unknown = JSON.parse(body);
    if (validTheme(theme)) return theme;
  } catch {
    // Invalid or partial fences remain ordinary code.
  }
}

function ThemeCard({
  theme,
  state,
  dispatch,
}: PluginContext & { theme: NamedTheme }) {
  const { t } = useTranslation("settings");
  const { nodeId } = useChatComposer();
  const active = useSelection();
  const [message, setMessage] = useState<string>();
  const library = readLibrary(state);
  const target = state.nodes[nodeId];
  const owner = readLibrary({ local: nodeId, nodes: { [nodeId]: target } });
  const existing = namedThemes(library).find((item) =>
    sameTheme(item.theme, theme),
  );
  const offline = !owner.target || owner.scope !== library.scope;
  const preview = palette(theme.colors);
  async function save() {
    if (
      existing ||
      offline ||
      message === "saving" ||
      message === "uncertain" ||
      message === "saved"
    )
      return;
    setMessage("saving");
    try {
      await changeTheme(dispatch, owner, theme);
      setMessage("saved");
    } catch (reason) {
      setMessage(themeError(reason));
    }
  }
  return (
    <div className="ui-card my-3 flex max-w-sm flex-col gap-3 p-3">
      <div className="flex items-center gap-3">
        <span className="w-24 shrink-0 overflow-hidden rounded-lg border">
          <Preview theme={preview} />
        </span>
        <div className="min-w-0">
          <strong className="text-sm">{theme.name}</strong>
          <div className="mt-1 flex flex-wrap gap-1" aria-hidden="true">
            {(
              [
                "background",
                "sidebar",
                "selection",
                "primary",
                "foreground",
              ] as const
            ).map((role) => (
              <span
                key={role}
                style={{ backgroundColor: preview.effective[role] }}
                className="size-5 rounded-full border border-foreground/20"
              />
            ))}
          </div>
        </div>
      </div>
      {existing ? (
        <Button
          className="h-10"
          variant="outline"
          aria-pressed={active === existing.id}
          onClick={() => selectCustom(library.scope, existing.id, existing)}
        >
          {t(active === existing.id ? "applied" : "apply")}
        </Button>
      ) : (
        <>
          <p role="status" className="ui-hint">
            {t(message ?? (offline ? "offline" : "sharing"))}
          </p>
          <Button
            className="h-10"
            disabled={
              offline ||
              message === "saving" ||
              message === "uncertain" ||
              message === "saved"
            }
            onClick={save}
          >
            {t("saveTheme")}
          </Button>
        </>
      )}
    </div>
  );
}

export function ThemeBlock(context: PluginContext) {
  const block = useReplyBlock();
  if (
    block?.name !== "inf-theme" ||
    block.kind !== "fence" ||
    block.status !== "closed"
  )
    return block?.fallback;
  const theme = suggestion(block.body);
  return theme ? (
    <ThemeCard key={block.body} {...context} theme={theme} />
  ) : (
    block.fallback
  );
}
