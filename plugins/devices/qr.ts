import { encode } from "uqr";

export function phoneCode(token: string) {
  // Keep the entire invitation on this device. No remote QR service or URL.
  const { data, size } = encode(token, { ecc: "M", border: 0 });
  const rows = data.map((row) => row.map((bit) => (bit ? "1" : "0")).join(""));
  return { size: size + 8, path: qrPath(rows) };
}

function qrPath(rows: string[]) {
  // A single SVG path keeps large codes cheap to render. Reserve a quiet zone
  // of four modules on every side through the viewBox.
  return rows
    .map((row, y) =>
      Array.from(
        row.matchAll(/1+/g),
        ({ index, 0: run }) => `M${index} ${y}h${run.length}v1h-${run.length}z`,
      ).join(""),
    )
    .join("");
}
