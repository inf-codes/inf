import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import { useEffect, useRef, useState } from "react";

type Status =
  "available" | "ready" | "downloading" | "cancelling" | "failed" | "invalid";
export interface Model {
  id: string;
  name: string;
  licence: string;
  bytes: number;
  received: number;
  status: Status;
}
export type ModelAction = "installModel" | "cancelDownload" | "removeModel";

export function readModels(value: Json): Model[] | null {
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
        status !== "cancelling" &&
        status !== "failed" &&
        status !== "invalid")
    )
      return null;
    models.push({ id, name, licence, bytes, received, status });
  }
  return models;
}

export const inProgress = (model: Model) =>
  model.status === "downloading" || model.status === "cancelling";

// Mounted for one online computer. Ignore late replies on navigation and
// refresh only the list after an uncertain mutation, never the action itself.
export function useModels(
  dispatch: Dispatch,
  node: string,
  snapshot: Json | undefined,
) {
  const [models, setModels] = useState<Model[] | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"unknown" | "busy" | "actionFailed">();
  const [revision, retry] = useState(0);
  const signal = JSON.stringify(snapshot);
  const busy = useRef(false);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const result = await dispatch(node, {
        plugin: "voice",
        action: "models",
      }).then(readModels, () => null);
      if (!live) return;
      setModels(result);
      if (result?.some(inProgress)) timer = setTimeout(read, 500);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [node, dispatch, revision, signal]);

  function refresh() {
    setError(undefined);
    retry((n) => n + 1);
  }

  async function change(action: ModelAction, model: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      await dispatch(node, { plugin: "voice", action, payload: { model } });
    } catch (reason) {
      setError(
        reason === "outcome_unknown"
          ? "unknown"
          : reason === "busy"
            ? "busy"
            : "actionFailed",
      );
    } finally {
      busy.current = false;
      setPending(false);
      retry((n) => n + 1);
    }
  }

  return { models, pending, error, refresh, change };
}
