import { qrMatrix } from "../../../plugins/devices/qr";

export function terminalQr(input: unknown, columns: number) {
  const matrix = qrMatrix(input);
  const width = matrix.length + 8;
  if (columns && columns < width)
    throw Error(
      `Expand this terminal to at least ${width} columns or use Inf Devices`,
    );
  const blank = "0".repeat(width);
  const margin = Array<string>(4).fill(blank);
  const padded = [
    ...margin,
    ...matrix.map((row) => `0000${row}0000`),
    ...margin,
    blank,
  ];
  const lines: string[] = [];
  for (let y = 0; y < padded.length; y += 2) {
    let line = "";
    for (let x = 0; x < width; x++) {
      const top = Number(padded[y][x]);
      const bottom = Number(padded[y + 1][x]);
      line += " ▀▄█"[top + bottom * 2];
    }
    lines.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return lines.join("\n");
}
