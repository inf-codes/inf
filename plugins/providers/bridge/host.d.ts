declare module "*-host.js" {
  export const experimental_providerBridge: {
    experimental_apiVersion: number;
    start?(context: {
      pluginId: string;
      dataDir: string;
      tempDir: string;
    }): void;
    onClose?(): void;
    onSigterm?(): void;
    onSigint?(): void;
    handleLine(line: string): void;
  };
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
