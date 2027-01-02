import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { isLanguage, type Language } from "./preferences";
import { codeOf, isObject } from "./rpc";

type Status = "available" | "ready" | "downloading" | "failed" | "invalid";
export interface Model {
  id: string;
  name: string;
  licence: string;
  bytes: number;
  received: number;
  status: Status;
  languages: Language[];
  preview?: "stream" | "window";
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
    // Older hosts only support a language override on Whisper and never
    // receive preview traffic. Capability discovery is per selected host.
    const languages: Language[] = Array.isArray(item.languages)
      ? [...new Set(item.languages.filter(isLanguage))]
      : id.startsWith("whisper-")
        ? ["ru", "en"]
        : [];
    const preview =
      item.preview === "stream" || item.preview === "window"
        ? item.preview
        : undefined;
    models.push({
      id,
      name,
      licence,
      bytes,
      received,
      status,
      languages,
      preview,
    });
  }
  return models;
}

// The caller is keyed by node. A download continues on that node if the
// settings page closes. Only the read is retried after a lost reply.
export function useModels(
  source: "settings" | "composer" | undefined,
  preferred?: string,
) {
  const { query } = useCore();
  const [models, setModels] = useState<Model[] | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"unknown" | "busy" | "actionFailed">();
  const [revision, retry] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    if (!source) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    async function read() {
      if (!live || reading || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      const result = await query("voice.models", {}).then(
        readModels,
        () => null,
      );
      reading = false;
      if (!live) return;
      setModels(result);
      // Downloads don't advance the chat cursor. Keep watching a visible
      // composer only while its local model is missing or downloading.
      if (result?.some((m) => m.status === "downloading")) {
        timer = setTimeout(read, 500);
      } else if (source === "settings") timer = setTimeout(read, 2000);
      else if (
        !result?.some(
          (m) => m.status === "ready" && (!preferred || m.id === preferred),
        )
      )
        timer = setTimeout(read, 8000);
    }
    void read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [source, preferred, query, revision]);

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
