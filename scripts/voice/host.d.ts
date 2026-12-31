declare module "*-host.js" {
  const host: {
    handlers: {
      "codex.ai.transcribe"(
        input: {
          model: string;
          audioBase64: string;
          mimeType: string;
          filename: string;
          hint: string | null;
          timeoutMs: number;
        },
        context: { signal: AbortSignal },
      ): Promise<{ ok: true; text: string } | { ok: false; code: string }>;
    };
  };
  export default host;
}
