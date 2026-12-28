import { prepareFile } from "../chat-composer/files";
import { badge, type Note, type Size } from "./annotations";

// Canvas limits vary across WebViews. Preserve the decoded source resolution
// within a single bounded surface, independently of zoom or device pixel ratio.
export function rasterSize({ width, height }: Size) {
  if (!width || !height) throw Error("Invalid image size");
  const scale = Math.min(
    1,
    4096 / Math.max(width, height),
    Math.sqrt(12_000_000 / (width * height)),
  );
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

function asBlob(canvas: HTMLCanvasElement, type = "image/png") {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("Image encoding failed"))),
      type,
      0.94,
    ),
  );
}

export function drawNotes(context: CanvasRenderingContext2D, notes: Note[]) {
  const { width, height } = context.canvas;
  const radius = Math.max(
    10,
    Math.min(
      Math.round(Math.max(width, height) / 70),
      Math.floor(Math.min(width, height) / 3),
    ),
  );
  const line = Math.max(2, radius / 5);
  context.lineJoin = "round";
  for (const note of notes) {
    if (!note.width) continue;
    const rect = [
      note.x * width,
      note.y * height,
      note.width * width,
      note.height * height,
    ] as const;
    context.fillStyle = "rgba(55, 96, 235, .16)";
    context.fillRect(...rect);
    context.strokeStyle = "#fff";
    context.lineWidth = line * 2;
    context.strokeRect(...rect);
    context.strokeStyle = "#2851ca";
    context.lineWidth = line;
    context.strokeRect(...rect);
  }
  // Draw numbers last so a later rectangle cannot paint over a badge.
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `bold ${radius * 1.24}px sans-serif`;
  notes.forEach((note, i) => {
    const { x, y } = badge(note, context.canvas, radius + line);
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = "#2851ca";
    context.fill();
    context.lineWidth = line * 0.7;
    context.strokeStyle = "#fff";
    context.stroke();
    context.fillStyle = "#fff";
    context.fillText(String(i + 1), x, y + radius * 0.05, radius * 1.65);
  });
}

export async function renderImage(
  image: HTMLImageElement,
  notes: Note[],
  budget?: number,
) {
  await image.decode();
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const size = rasterSize({ width, height });
  const canvas = document.createElement("canvas");
  // Tiny images still need enough pixels for a readable number.
  const scale = notes.length
    ? Math.min(
        4096 / Math.max(size.width, size.height),
        Math.max(1, 40 / Math.min(size.width, size.height)),
      )
    : 1;
  canvas.width = Math.round(size.width * scale);
  canvas.height = Math.round(size.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw Error("No canvas");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  drawNotes(context, notes);
  let blob = await asBlob(canvas);
  if (budget !== undefined && blob.size > budget) {
    // Drop transparency only when the PNG won't fit. Use the same light
    // background and compression path as an oversized pasted image.
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    blob = await asBlob(canvas, "image/jpeg");
  }
  return {
    blob,
    resized:
      canvas.width !== width ||
      canvas.height !== height ||
      blob.type !== "image/png",
  };
}

export async function exportNotes(
  image: HTMLImageElement,
  name: string,
  notes: Note[],
  budget: number,
) {
  const { blob, resized } = await renderImage(image, notes, budget);
  const extension = blob.type === "image/png" ? "png" : "jpg";
  const file = new File(
    [blob],
    `annotated-${name.replace(/\.[^.]+$/, "")}.${extension}`,
    { type: blob.type },
  );
  const copy = await prepareFile(file, budget);
  return { ...copy, resized: resized || copy.resized };
}
