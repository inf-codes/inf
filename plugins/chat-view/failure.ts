import { formatTimeLimit } from "@inf.codes/ui/lib/time-limit";
import type { Translate } from "@inf.codes/ui-runtime";

// Core keeps "code: message" for diagnostics. Never change the stored error.
export function describeFailure(
  error: string | null | undefined,
  { locale, t }: { locale: string; t: Translate },
): { title: string; hint?: string } {
  const raw = error?.trim() ?? "";
  const match = /^([a-z][a-z0-9_]*)(?::\s*([\s\S]*))?$/.exec(raw);
  const code = match?.[1];
  const reason = match?.[2] ?? "";
  function message(title: string, hint = "review") {
    return { title: t(title), hint: t(hint) };
  }
  switch (code) {
    case "process_timeout": {
      const ms = Number(/\(timeoutMs=(\d+)\)$/.exec(reason)?.[1]);
      const limit = formatTimeLimit(ms, locale);
      return {
        title: limit ? t("timeoutWithLimit", { limit }) : t("timeout"),
        hint: t("review"),
      };
    }
    case "plugin_timeout":
      return message("pluginTimeout");
    case "timeout":
      return message(
        "wait",
        reason === "Interaction expired" ? "reply" : "review",
      );
    case "process_closed":
      return message("closed");
    case "response_interrupted":
      return message("partial");
    case "process_output":
      return message("output", "shorten");
    case "plugin_limit":
    case "output_limit":
      return message("limit", "steps");
    case "binary_untrusted":
      return message("reconnect", "verify");
    case "process_start":
    case "provider_unavailable":
    case "plugin_disabled":
      return message("start", "settings");
    case "acp_protocol":
    case "acp_version":
    case "claude_protocol":
    case "codex_protocol":
      return message("protocol", "settings");
    case "codex_error":
    case "codex_stopped":
      if (reason.includes("sign-in")) return message("signIn", "settings");
      if (reason.includes("usage limit")) return message("usage", "reset");
      if (reason.includes("context limit"))
        return message(
          "context",
          reason.includes("/compact") ? "compact" : "newChat",
        );
      if (reason.includes("could not compact"))
        return message("context", "newChat");
      if (reason.includes("model in Settings")) return { title: t("model") };
      if (reason.includes("temporarily overloaded"))
        return { title: t("busy") };
      return message("codex");
  }
  // Preserve the adapter’s own instructions, especially uncertain delivery.
  if (
    reason &&
    (code?.startsWith("dots_") ||
      code === "unsupported" ||
      code === "invalid_params")
  )
    return { title: reason };
  if (!code && raw && !raw.includes("\n") && raw.length <= 240)
    return { title: raw };
  return message("failed");
}
