import { callId, identifier, record } from "../protocol";
import type { Utterance, VoiceNotice } from "./commands";
import { listenLocally } from "./local-speech";

export type VoiceMode = "waiting" | "audio" | "local" | "captions";
export type VoiceControl = {
  signal: AbortSignal;
  local?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  submit: (entry: Utterance) => void;
  mode: (value: VoiceMode) => void;
  notice: (message?: VoiceNotice) => void;
};

// The call transports audio, never tools. Only finalized *user input* can
// begin a control request. Assistant output, partial captions, arbitrary
// function calls and historical messages are not execution inputs.
export function voiceBridge(
  control: VoiceControl,
  call: string,
  stream: MediaStream,
) {
  const closeCall = new AbortController();
  const closeLocal = new AbortController();
  const signal = AbortSignal.any([control.signal, closeCall.signal]);
  const seen = new Set<string>();
  let enabled = true;
  let source: "local" | "captions" | undefined;
  let revision = 0;
  let pending: string | undefined;
  function close() {
    if (closeCall.signal.aborted) return;
    closeCall.abort();
    closeLocal.abort();
    control.signal.removeEventListener("abort", close);
    control.mode("audio");
    control.notice();
  }
  function final(utterance: string, text: string, from: "local" | "captions") {
    const input = text.trim();
    if (
      signal.aborted ||
      !enabled ||
      !callId(call) ||
      !identifier(utterance) ||
      seen.has(utterance) ||
      !input ||
      (source && source !== from)
    )
      return;
    if (seen.size >= 1024) return close();
    seen.add(utterance);
    // Pick exactly one transcript source per call. A late server transcript
    // must not issue a second request for an already transcribed mic segment.
    if (!source) {
      source = from;
      if (from === "captions") closeLocal.abort();
      control.mode(from);
    }
    const request = crypto.randomUUID();
    control.submit({
      call,
      utterance,
      request,
      text: input,
      signal,
      update(result) {
        if (!signal.aborted) control.notice(result);
      },
    });
  }
  function received(event: unknown) {
    if (signal.aborted || !record(event) || !identifier(event.item_id)) return;
    if (event.type === "input_audio_buffer.committed") {
      if (enabled) pending = event.item_id;
      else seen.add(event.item_id);
      return;
    }
    if (
      event.type !== "conversation.item.input_audio_transcription.completed" ||
      typeof event.transcript !== "string" ||
      (event.role !== undefined && event.role !== "user") ||
      (event.content_index !== undefined && event.content_index !== 0)
    )
      return;
    if (!enabled) {
      seen.add(event.item_id);
      return;
    }
    final(event.item_id, event.transcript, "captions");
  }
  function enable(value: boolean) {
    if (value === enabled) return;
    enabled = value;
    revision++;
    pending = undefined;
  }
  if (control.signal.aborted || !callId(call)) close();
  else {
    control.signal.addEventListener("abort", close, { once: true });
    control.mode("audio");
    if (control.local) {
      const onDevice = AbortSignal.any([signal, closeLocal.signal]);
      void listenLocally(
        stream,
        control.local,
        onDevice,
        (ready) => {
          if (!signal.aborted && source !== "captions")
            control.mode(ready ? "local" : "audio");
        },
        (promise) => {
          const current = revision;
          const id = pending ?? crypto.randomUUID();
          pending = undefined;
          void promise.then((text) => {
            if (text && !onDevice.aborted && current === revision)
              final(id, text, "local");
          });
        },
      ).catch(() => {});
    }
  }
  return { received, enable, close };
}
