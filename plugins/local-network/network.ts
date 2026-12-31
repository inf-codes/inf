import type { LanStatus } from "@inf.codes/plugin-sdk/server";

// QuickJS has no browser URL API. Accept only the host's canonical LAN route,
// never a public endpoint, a relay URL or a link with embedded credentials.
function privateAddress(value: string) {
  const match =
    /^ws:\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})\/v1\/lan$/.exec(value);
  if (!match || Number(match[2]) < 1024 || Number(match[2]) > 65535)
    return false;
  const octets = match[1].split(".");
  if (octets.some((s) => Number(s) > 255 || String(Number(s)) !== s))
    return false;
  const [a, b] = octets.map(Number);
  return (
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  );
}

export function statusForDisplay(status: LanStatus): LanStatus {
  if (!status || typeof status.enabled !== "boolean")
    throw new Error("Could not verify local network status.");
  const { enabled, address, error } = status;
  if (error !== undefined && typeof error !== "string")
    throw new Error("Could not verify local network status.");
  if (error?.trim()) return { enabled, address: null, error: error.trim() };
  if (!enabled) return { enabled, address: null };
  if (typeof address !== "string" || !privateAddress(address))
    return {
      enabled,
      address: null,
      error:
        "No private LAN address available. Check Wi-Fi or Ethernet on the owner computer and refresh there.",
    };
  return { enabled, address };
}
