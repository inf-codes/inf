import type host from "./dist/codex-host.js";

type Transcribe = (typeof host.handlers)["codex.ai.transcribe"];
export const extension = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
} as const;

// Reuse the same host contract and transcription model as the shipped Codex
// plugin. Never send local paths, API error bodies or auth values over RPC.
export async function transcribe(input: unknown, handler: Transcribe) {
  if (
    !input ||
    typeof input !== "object" ||
    !("audio" in input) ||
    typeof input.audio !== "string" ||
    !input.audio.length ||
    input.audio.length > 906668 ||
    !("mimeType" in input) ||
    typeof input.mimeType !== "string" ||
    !Object.hasOwn(extension, input.mimeType)
  )
    return { error: "invalid_audio" };
  const mimeType = input.mimeType as keyof typeof extension;
  const timeoutMs = 22_000;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await handler(
      {
        audioBase64: input.audio,
        filename: `voice.${extension[mimeType]}`,
        mimeType,
        hint: null,
        model: "gpt-transcribe",
        timeoutMs,
      },
      { signal },
    );
    if (response.ok) {
      const text = response.text.trim();
      return text && text.length <= 32_768
        ? { text }
        : { error: "invalid_audio" };
    }
    switch (response.code) {
      case "auth_required":
      case "rate_limited":
      case "timeout":
        return { error: response.code };
      case "service_unavailable":
        return { error: "unavailable" };
      default:
        return { error: "failed" };
    }
  } catch {
    return { error: signal.aborted ? "timeout" : "failed" };
  }
}
