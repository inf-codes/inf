import { defineApp } from "@inf.codes/plugin-sdk/app";
import { Button } from "@inf.codes/ui/components/button";
import { useState } from "react";

const labels = {
  en: {
    count: "Count chats",
    retry: "Try again",
    total: "Chats",
    details: "Show totals by device",
    on: "On",
    off: "Off",
    saveError: "Could not save this setting.",
  },
  ru: {
    count: "Посчитать чаты",
    retry: "Повторить подсчёт",
    total: "Чатов",
    details: "Показывать число чатов по устройствам",
    on: "Вкл.",
    off: "Выкл.",
    saveError: "Не удалось сохранить настройку.",
  },
};

export default defineApp(function ChatCount({
  Slot,
  call,
  nodes,
  locale,
  page,
  settings,
  saveSettings,
}) {
  const [results, setResults] = useState<{ id: string; count: number }[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const text = labels[locale];
  const byDevice = settings.byDevice === true;
  const connected = nodes.filter(({ online }) => online);

  if (page === "display")
    return (
      <div
        style={{
          display: "flex",
          gap: 12,
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <span>{text.details}</span>
        <Button
          variant="outline"
          aria-label={text.details}
          aria-pressed={byDevice}
          onClick={async () => {
            setError(false);
            try {
              await saveSettings({ ...settings, byDevice: !byDevice });
            } catch {
              setError(true);
            }
          }}
        >
          {byDevice ? text.on : text.off}
        </Button>
        {error && <span role="alert">{text.saveError}</span>}
      </div>
    );

  async function count() {
    setBusy(true);
    setError(false);
    try {
      setResults(
        await Promise.all(
          connected.map(async ({ id }) => ({
            id,
            count: Number(await call("chat-count", "count", null, id)),
          })),
        ),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ padding: "4px 0" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !connected.length}
          onClick={count}
        >
          {error ? text.retry : text.count}
        </Button>
        {results && !error && (
          <output>
            {byDevice
              ? results.map(({ id, count }) => `${id} · ${count}`).join(" / ")
              : `${text.total} · ${results.reduce((sum, r) => sum + r.count, 0)}`}
          </output>
        )}
      </div>
      <Slot name="details" />
    </div>
  );
});
