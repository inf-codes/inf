// The page can request an operation on a version the phone already found.
// URLs, files, package names, Android intents and network policy stay native.
export type AndroidCommand =
  | { operation: "check" }
  | { operation: "automatic"; enabled: boolean }
  | { operation: "download" | "install" | "settings"; version: string };

export type AndroidUpdate = {
  current: string;
  ready: string | null;
  automatic: boolean;
  status:
    | "idle"
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "progress"
    | "verifying"
    | "ready"
    | "installing"
    | "permission"
    | "checkFailed"
    | "downloadFailed"
    | "signatureFailed"
    | "installFailed";
  percent?: number;
  available?: string;
  size?: number;
};
