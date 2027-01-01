import { identifier, record } from "./protocol";

export type Account = {
  base: string;
  account: string;
  user: string;
  access: string;
};

export function validBase(base: string) {
  try {
    const url = new URL(base);
    return (
      url.protocol === "https:" &&
      base === url.origin + url.pathname &&
      base.endsWith("/") &&
      base.length <= 2048
    );
  } catch {
    return false;
  }
}

export function serviceBase(input: string) {
  const url = input.trim();
  const base = url.endsWith("/") ? url : `${url}/`;
  return validBase(base) ? base : undefined;
}

export const validAccess = (value: string) =>
  /^[A-Za-z0-9._~+/=:-]{16,8192}$/.test(value);
export const validGatewayToken = (value: string) =>
  /^[A-Za-z0-9._~-]{32,256}$/.test(value);

export function parseAccount(raw: string): Account {
  if (raw.length > 16384) throw Error();
  const json: unknown = JSON.parse(raw);
  const base =
    record(json) && typeof json.base === "string" && serviceBase(json.base);
  if (
    !record(json) ||
    Object.keys(json).length !== 4 ||
    !base ||
    !identifier(json.account) ||
    !identifier(json.user) ||
    typeof json.access !== "string" ||
    !validAccess(json.access)
  )
    throw Error();
  return {
    base,
    account: json.account,
    user: json.user,
    access: json.access,
  };
}
