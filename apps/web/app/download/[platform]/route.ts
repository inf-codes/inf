import { downloadHandler } from "../../installers";

const download = downloadHandler(() =>
  fetch("https://api.github.com/repos/inf-codes/inf/releases/latest", {
    headers: { "User-Agent": "inf.codes" },
    cache: "no-store",
    signal: AbortSignal.timeout(3500),
  }),
);

export async function GET(
  _request: Request,
  { params }: RouteContext<"/download/[platform]">,
) {
  return download((await params).platform);
}
