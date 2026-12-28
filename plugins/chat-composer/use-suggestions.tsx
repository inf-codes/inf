import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import type { PromptSuggestions } from "@inf.codes/ui/agents/prompt-input";
import { FileText, Sparkles } from "@inf.codes/ui/components/icons";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { fileScopeMismatch } from "../chats/attachments";
import type { ChatSurface, Draft } from "../chats/model";
import { skillScope } from "../chats/skills";
import { insertFiles } from "./inline-files";
import {
  type Catalog,
  type Destination,
  insertSkill,
  lookup,
  projectFile,
  triggerAt,
} from "./suggestions";

interface Props extends Destination {
  dispatch?: Dispatch;
  draft: Draft;
  update: ChatSurface["update"];
  select: (position: number) => void;
  enabled: boolean;
  model?: string;
}

export function useSuggestions({
  dispatch,
  nodeId,
  projectId,
  chatId,
  provider,
  model,
  draft,
  update,
  select,
  enabled,
}: Props) {
  const { t } = useTranslation("chat-composer");
  const [caret, setCaret] = useState<number | null>(null);
  const scope = skillScope(nodeId, projectId, provider);
  const mismatch = fileScopeMismatch(draft.files, nodeId, projectId)
    ? "fileScope"
    : draft.skills && draft.skills.scope !== scope
      ? "skillScope"
      : undefined;
  const token = enabled && dispatch ? triggerAt(draft.text, caret) : undefined;
  const kind = token?.kind;
  const query = kind === "file" ? (token?.query ?? "") : "";
  // Fetch one fresh provider catalog per opening, then filter it locally.
  // Never send the draft or a skill search string to a provider.
  const request = useMemo(() => {
    if (!dispatch || !kind) return;
    const target = { nodeId, projectId, chatId, provider, model };
    return { target, load: () => lookup(dispatch, target, kind, query) };
  }, [dispatch, nodeId, projectId, chatId, provider, model, kind, query]);
  const [result, setResult] = useState<{
    request: typeof request;
    catalog: Catalog;
  }>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = setTimeout(() => {
      void request.load().then(
        (catalog) => {
          if (active) setResult({ request, catalog });
        },
        () => {
          if (active)
            setResult({
              request,
              catalog: { items: [], status: "lookupFailed" },
            });
        },
      );
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [request]);

  const [reading, setReading] = useState(false);
  const [error, setError] = useState<"fileRead" | "fileLimit" | "fileType">();
  const active = useRef<AbortController | null>(null);
  // A stale click from a disappearing menu and a late chunk must both lose
  // ownership immediately on a caret, draft, model or destination change.
  const revision = useMemo(
    () => ({ request, draft, caret }),
    [request, draft, caret],
  );
  const current = useRef(revision);
  const reset = useEffectEvent(() => {
    if (reading) setReading(false);
    if (error) setError(undefined);
  });
  useLayoutEffect(() => {
    current.current = revision;
    reset();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [revision]);

  const catalog = result?.request === request ? result?.catalog : undefined;
  async function pick(value: string) {
    if (
      !token ||
      !request ||
      !dispatch ||
      current.current !== revision ||
      active.current
    )
      return;
    if (token.kind === "skill") {
      const { next, caret } = insertSkill(draft, token, value, scope);
      select(caret);
      update((previous) => (previous === draft ? next : previous));
      setCaret(null);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setReading(true);
    setError(undefined);
    try {
      const added = await projectFile(
        dispatch,
        request.target,
        value,
        draft,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      select(token.start + 1);
      update((previous) =>
        previous === draft ? insertFiles(previous, token, added) : previous,
      );
      setCaret(null);
    } catch (reason) {
      if (!controller.signal.aborted) {
        const code = reason instanceof Error ? reason.message : reason;
        setError(
          code === "fileLimit"
            ? code
            : code === "fileType" || code === "invalid_payload"
              ? "fileType"
              : "fileRead",
        );
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setReading(false);
      }
    }
  }

  let suggestions: PromptSuggestions | undefined;
  if (token && request) {
    const file = kind === "file";
    const Icon = file ? FileText : Sparkles;
    const search = token.query.toLowerCase();
    const limit = catalog?.limit;
    const capped = limit && (draft.skills?.items.length ?? 0) >= limit;
    const blocked = !file && (mismatch || capped);
    const matches =
      !catalog || blocked || reading
        ? []
        : file
          ? catalog.items
          : catalog.items.filter(
              (item) =>
                item.value.toLowerCase().includes(search) ||
                item.description.toLowerCase().includes(search),
            );
    function status() {
      if (reading) return "preparingFiles";
      if (error) return error;
      if (!catalog) return "lookingUp";
      if (blocked && mismatch) return mismatch;
      if (blocked) return limit === 1 ? "singleSkill" : "skillLimit";
      if (catalog.status) return catalog.status;
      if (!matches.length)
        return file
          ? "noFiles"
          : catalog.localOnly
            ? "noLocalSkills"
            : "noSkills";
      if (matches.length > 50) return "limitedSkills";
      if (catalog.localOnly) return "localSkills";
    }
    const message = status();
    suggestions = {
      key: JSON.stringify([scope, chatId, model, token]),
      label: t(file ? "projectFiles" : "skills"),
      status: message && t(message),
      items: matches.slice(0, 50).map((item) => ({
        ...item,
        icon: <Icon aria-hidden="true" />,
      })),
      pick,
    };
  }
  return { suggestions, onCaretChange: setCaret, reading, mismatch };
}
