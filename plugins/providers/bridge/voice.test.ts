import { expect, mock, test } from "bun:test";
import { transcribe } from "./voice";

const audio = "T2dnUzEyMzQ1Njc4";
test("voice requests use the Codex transcription contract with a fixed model, no disk file or user auth", async () => {
  for (const [mimeType, extension] of [
    ["audio/webm", "webm"],
    ["audio/mp4", "m4a"],
    ["audio/ogg", "ogg"],
  ]) {
    const payload = {
      audio,
      mimeType,
      model: "untrusted",
      filename: "untrusted",
    };
    const reply = await transcribe(payload, async (request, { signal }) => {
      expect(request).toEqual({
        model: "gpt-transcribe",
        audioBase64: audio,
        filename: `voice.${extension}`,
        mimeType,
        hint: null,
        timeoutMs: 22000,
      });
      expect(signal.aborted).toBe(false);
      return { ok: true, text: "  Раз два  " };
    });
    expect(reply).toEqual({ text: "Раз два" });
  }
});

test("unsupported inputs never touch the host", async () => {
  const handler = mock(async () => ({ ok: true as const, text: "unused" }));
  for (const value of [
    null,
    {},
    { mimeType: "audio/wav", audio },
    { mimeType: "__proto__", audio },
    { mimeType: "audio/mp4", audio: "a".repeat(906669) },
  ]) {
    expect(await transcribe(value, handler)).toEqual({
      error: "invalid_audio",
    });
  }
  expect(handler).not.toHaveBeenCalled();
});

test("Codex failures cannot leak provider credentials or diagnostic text", async () => {
  const request = { audio, mimeType: "audio/ogg" };
  expect(
    await transcribe(request, async () => ({
      ok: false,
      code: "auth_required",
      message: "private",
    })),
  ).toEqual({ error: "auth_required" });
  expect(
    await transcribe(request, async () => {
      throw Error("private");
    }),
  ).toEqual({ error: "failed" });
  expect(
    await transcribe(request, async () => ({ ok: true, text: "  " })),
  ).toEqual({ error: "invalid_audio" });
});
