import { record } from "../protocol";
import { health } from "./protocol";

// Do not offer an unusable connector on older hosts or before the relay
// is published. This request contains no profile or ChatGPT identifiers.
export async function available(stop: AbortSignal) {
  try {
    const response = await fetch(health, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.any([stop, AbortSignal.timeout(4500)]),
    });
    if (
      !response.ok ||
      !response.headers.get("content-type")?.startsWith("application/json")
    )
      return false;
    const value: unknown = await response.json();
    return (
      record(value) && value.service === "inf-dots-mcp" && value.version === 1
    );
  } catch {
    return false;
  }
}
