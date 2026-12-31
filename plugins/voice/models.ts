import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { codeOf, isObject } from "./rpc";

type Status = "available" | "ready" | "downloading" | "failed" | "invalid";
export interface Model {
  id: string;
  name: string;
  licence: string;
  bytes: number;
  received: number;
  status: Status;
}

export function readModels(value: unknown): Model[] | null {
  if (!isObject(value) || !Array.isArray(value.models) || !value.models.length)
    return null;
  const models: Model[] = [];
  for (const item of value.models) {
    if (!isObject(item)) return null;
    const { id, name, licence, bytes, received, status } = item;
    if (
      typeof id !== "string" ||
      !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(id) ||
      models.some((item) => item.id === id) ||
      typeof name !== "string" ||
      !name ||
      typeof licence !== "string" ||
      typeof bytes !== "number" ||
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      typeof received !== "number" ||
      !Number.isSafeInteger(received) ||
      received < 0 ||
      received > bytes ||
      (status !== "available" &&
        status !== "ready" &&
        status !== "downloading" &&
        status !== "failed" &&
        status !== "invalid")
    )
      return null;
    models.push({ id, name, licence, bytes, received, status });
  }
  return models;
}

// The caller is keyed by node. A download continues on that node if the
// settings page closes. Only the read is retried after a lost reply.
export function useModels(enabled = true) {
  const { query } = useCore();
  const [models, setModels] = useState<Model[] | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"unknown" | "busy" | "actionFailed">();
  const [revision, retry] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const result = await query("voice.models", {}).then(
        readModels,
        () => null,
      );
      if (!live) return;
      setModels(result);
      if (result?.some((m) => m.status === "downloading"))
        timer = setTimeout(read, 500);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, query, revision]);

  function refresh() {
    setError(undefined);
    retry((n) => n + 1);
  }

  async function download(model: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      const result = await query("voice.download", { model });
      if (!isObject(result) || !result.ok)
        setError(
          isObject(result) && result.error === "busy" ? "busy" : "actionFailed",
        );
    } catch (reason) {
      setError(
        codeOf(reason) === "outcome_unknown" ? "unknown" : "actionFailed",
      );
    } finally {
      busy.current = false;
      setPending(false);
      retry((n) => n + 1);
    }
  }

  return { models, pending, error, refresh, download };
}
