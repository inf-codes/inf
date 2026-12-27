// Bun's text import attributes embed these TS sources as strings.
declare module "*/plugin-sdk/src/app" {
  const source: string;
  export default source;
}

declare module "*/plugin-sdk/src/server" {
  const source: string;
  export default source;
}
