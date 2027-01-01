export const origin = "https://docs.inf.codes";

export function alternateUrls(url: string) {
  const path = url.replace(/^\/en(?=\/|$)/, "") || "/";
  return {
    ru: new URL(path, origin).href,
    en: new URL(path === "/" ? "/en" : `/en${path}`, origin).href,
  };
}
