/** Validate the local RPC response before rendering any untrusted characters. */
export function qrMatrix(input: unknown): string[] {
  if (
    !Array.isArray(input) ||
    input.length < 21 ||
    input.length > 177 ||
    input.length % 4 !== 1 ||
    !input.every(
      (row) =>
        typeof row === "string" &&
        row.length === input.length &&
        /^[01]+$/.test(row),
    )
  )
    throw Error("Invalid QR data");
  return input;
}

export function qrPath(rows: string[]) {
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
