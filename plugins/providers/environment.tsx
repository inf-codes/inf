import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useEffect, useId, useRef, useState } from "react";
import { catalog } from "./catalog";

function namesOf(data: Json) {
  if (
    !Array.isArray(data) ||
    !data.every(
      (key): key is string =>
        typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key),
    )
  ) {
    throw Error("Invalid environment response");
  }
  return data;
}

export function Environment({
  nodeId,
  id,
  dispatch,
}: {
  nodeId: string;
  id: string;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("providers");
  const [names, setNames] = useState<string[]>();
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [reload, retry] = useState(0);
  const secret = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const field = useId();
  const loaded = names !== undefined;
  useEffect(() => {
    if (loaded) panel.current?.scrollIntoView({ block: "nearest" });
  }, [loaded]);
  const replace = names?.includes(name);

  useEffect(() => {
    let current = true;
    void dispatch(nodeId, {
      plugin: "providers",
      action: "env",
      payload: { id },
    })
      .then(namesOf)
      .then(
        (keys) => {
          if (current) setNames(keys);
        },
        () => {
          if (current) setError("env.unavailable");
        },
      );
    return () => {
      current = false;
    };
  }, [nodeId, id, dispatch, reload]);

  async function save(key: string, value: string | null) {
    if (saving || !names) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await dispatch(nodeId, {
        plugin: "providers",
        action: "set-env",
        payload: { id, name: key, value },
      });
      catalog(dispatch).invalidate(nodeId);
      setNames(namesOf(result));
      setRemoving(undefined);
      if (value !== null || key === name) {
        setName("");
        if (secret.current) secret.current.value = "";
      }
    } catch (reason) {
      if (reason === "outcome_unknown") {
        if (secret.current) secret.current.value = "";
        setNames(undefined);
        setError("uncertain");
      } else
        setError(reason === "invalid_payload" ? "env.invalid" : "changeFailed");
    } finally {
      setSaving(false);
    }
  }

  if (!names)
    return error ? (
      <div className="space-y-2">
        <p role="alert" className="ui-hint">
          {t(error)}
        </p>
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setError(undefined);
            retry((n) => n + 1);
          }}
        >
          {t("env.reload")}
        </Button>
      </div>
    ) : (
      <p role="status" className="ui-hint">
        {t("env.loading")}
      </p>
    );

  return (
    <div ref={panel} className="scroll-my-6 space-y-3">
      {!!names.length && (
        <ul className="divide-y border-b">
          {names.map((key) => (
            <li
              className="flex flex-wrap items-center justify-end gap-1 py-1.5"
              key={key}
            >
              <code className="min-w-0 flex-1 basis-28 text-xs [overflow-wrap:anywhere]">
                {key}
              </code>
              {removing === key ? (
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setRemoving(undefined)}
                  >
                    {t("env.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={saving}
                    onClick={() => void save(key, null)}
                  >
                    {t("env.remove")}
                  </Button>
                </div>
              ) : (
                <>
                  <Button
                    size="icon-sm"
                    className="pointer-coarse:size-10"
                    variant="ghost"
                    disabled={saving}
                    aria-label={t("env.edit", { name: key })}
                    onClick={() => {
                      setName(key);
                      setRemoving(undefined);
                      if (secret.current) {
                        secret.current.value = "";
                        secret.current.focus();
                      }
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button
                    size="icon-sm"
                    className="pointer-coarse:size-10"
                    variant="ghost"
                    disabled={saving}
                    aria-label={t("env.delete", { name: key })}
                    onClick={() => setRemoving(key)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="space-y-3"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (secret.current?.value) void save(name, secret.current.value);
        }}
      >
        <div className="grid gap-3 @md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={field}>{t("env.name")}</Label>
            <Input
              className="font-mono h-10 sm:h-9"
              id={field}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="API_KEY"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              pattern="[A-Za-z_][A-Za-z0-9_]*"
              maxLength={128}
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${field}-value`}>{t("env.value")}</Label>
            <Input
              className="h-10 sm:h-9"
              id={`${field}-value`}
              type="password"
              ref={secret}
              autoComplete="new-password"
              placeholder="••••••••"
              required
              maxLength={8192}
              disabled={saving}
            />
          </div>
        </div>
        {error && (
          <p role="alert" className="ui-hint">
            {t(error)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-52 text-xs leading-5 text-muted-foreground">
            {t("env.hint")}
          </p>
          <Button
            type="submit"
            className="h-10 @max-sm:w-full sm:h-9"
            disabled={saving || !name}
          >
            {saving ? (
              <LoaderCircle
                aria-hidden="true"
                className="motion-safe:animate-spin"
              />
            ) : replace ? (
              <Check aria-hidden="true" />
            ) : (
              <Plus aria-hidden="true" />
            )}
            {t(replace ? "env.replace" : "env.add")}
          </Button>
        </div>
      </form>
    </div>
  );
}
