export function absolutePath(value: string) {
  return value.startsWith("/") && value.length > 1 && !/\p{Cc}/u.test(value);
}

export function clientConfig(
  adapter: string,
  profile: string,
  allowWrite: boolean,
) {
  if (!absolutePath(adapter) || !absolutePath(profile)) return "";
  const args = [adapter, "--profile", profile];
  if (allowWrite) args.push("--allow-write");
  return JSON.stringify(
    { mcpServers: { inf: { command: "bun", args } } },
    null,
    2,
  );
}
