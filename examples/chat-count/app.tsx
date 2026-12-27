import { defineApp } from "@inf.codes/plugin-sdk/app";
import { Button } from "@inf.codes/ui/components/button";
import { useState } from "react";

export default defineApp(function ChatCount({ call, nodes }) {
  const [label, setLabel] = useState("Посчитать чаты");
  const [busy, setBusy] = useState(false);

  async function count() {
    setBusy(true);
    try {
      const connected = nodes.filter(({ online }) => online);
      const totals = await Promise.all(
        connected.map(({ id }) => call("chat-count", "count", null, id)),
      );
      const total = totals.reduce<number>(
        (sum, value) => sum + Number(value),
        0,
      );
      setLabel(`Чатов на подключённых устройствах — ${total}`);
    } catch {
      setLabel("Повторить подсчёт");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant="outline"
      disabled={busy || !nodes.some((n) => n.online)}
      onClick={count}
    >
      {label}
    </Button>
  );
});
