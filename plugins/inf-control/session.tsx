import { errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useRef, useState } from "react";
import { backend, type Overview } from "./model";
import { useOverview } from "./overview";

export function useSession(visible: boolean) {
  const overview = useOverview(visible);
  const { plugin } = useCore();
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState("");
  const saving = useRef(false);
  async function submit(
    method: "configure" | "stop" | "decide" | "request",
    params: Record<string, unknown>,
    done?: () => void,
  ) {
    if (!overview.live || saving.current) return;
    saving.current = true;
    setBusy(true);
    fail("");
    try {
      if (method === "configure")
        overview.confirmPolicy(await plugin<Overview>(backend, method, params));
      else await plugin(backend, method, params);
      done?.();
    } catch (error) {
      fail(errorMessage(error));
    } finally {
      saving.current = false;
      setBusy(false);
      overview.refresh();
    }
  }
  return { ...overview, failure, busy, submit, dismiss: () => fail("") };
}
export type Session = ReturnType<typeof useSession>;
