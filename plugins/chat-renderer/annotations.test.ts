import { expect, test } from "bun:test";
import { editFiles, removeFile } from "../chat-composer/inline-files";
import {
  fileScopeMismatch,
  inlineFile,
  type LocalFile,
  maxBytes,
  maxFiles,
  messageText,
} from "../chats/attachments";
import { blankDraft, type Draft, submitDraft } from "../chats/model";
import { skillScope, submittedSkills } from "../chats/skills";
import { drawNotes, rasterSize } from "./annotation-export";
import {
  annotatedDraft,
  annotationLimit,
  badge,
  hitTest,
  region,
  relativePoint,
} from "./annotations";

const size = { width: 800, height: 600 };
const point = { x: 0.25, y: 0.75 };
const other = { x: 0.75, y: 0.25 };
const notes = [
  { ...region(point, other, size), text: "First" },
  { ...region(other, other, size), text: "Second\nline" },
];
const copy: LocalFile = {
  id: "copy",
  name: "copy.png",
  mimeType: "image/png",
  bytes: new Uint8Array([3, 5]),
  size: 2,
};

test("zoomed and scrolled coordinates normalize both drag directions and clamp outside releases", () => {
  expect(
    relativePoint({ x: 100, y: 400 }, { ...size, x: -100, y: -50 }),
  ).toEqual(point);
  expect(
    relativePoint({ x: 1000, y: -200 }, { ...size, x: 50, y: 20 }),
  ).toEqual({ x: 1, y: 0 });
  for (const [a, b] of [
    [point, other],
    [other, point],
    [
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.75 },
    ],
    [
      { x: 0.75, y: 0.75 },
      { x: 0.25, y: 0.25 },
    ],
  ])
    expect(region(a, b, size)).toEqual({
      x: 0.25,
      y: 0.25,
      width: 0.5,
      height: 0.5,
    });
  expect(region(point, { x: 0.251, y: 0.752 }, size)).toEqual({
    ...point,
    width: 0,
    height: 0,
  });
  expect(hitTest(notes, point, size)).toBe(0);
  expect(hitTest(notes, other, size)).toBe(1);
  expect(hitTest(notes, { x: 1, y: 1 }, size)).toBe(-1);
});

test("export uses the decoded orientation, caps large images and draws the corresponding numbers inside every edge", () => {
  expect(rasterSize(size)).toEqual(size);
  expect(rasterSize({ width: 2000, height: 8000 })).toEqual({
    width: 1024,
    height: 4096,
  });
  const large = rasterSize({ width: 9000, height: 9000 });
  expect(large.width * large.height).toBeLessThanOrEqual(12_000_000);
  const corners = [0, 1].flatMap((x) =>
    [0, 1].map((y) => ({ ...notes[1], x, y })),
  );
  const numbers: string[] = [];
  drawNotes(
    {
      canvas: size,
      beginPath() {},
      arc() {},
      fill() {},
      stroke() {},
      fillText(label: string, x: number, y: number) {
        expect(x).toBeGreaterThan(11);
        expect(x).toBeLessThan(789);
        expect(y).toBeGreaterThan(11);
        expect(y).toBeLessThan(589);
        numbers.push(label);
      },
    } as unknown as CanvasRenderingContext2D,
    corners,
  );
  expect(numbers).toEqual(["1", "2", "3", "4"]);
  expect(badge(corners[3], size, 12)).toEqual({ x: 788, y: 588 });
});

test("append keeps mixed file order, strips injected tokens and allows removing just the list", () => {
  const draft: Draft = {
    text: `${inlineFile} before ${inlineFile} after`,
    files: [
      { ...copy, id: "source" },
      { ...copy, mimeType: "text/plain", id: "code" },
    ],
    status: "uploadFailed",
  };
  const next = annotatedDraft(draft, copy, `Source${inlineFile}`, notes);
  expect(next.files?.[0]).toBe(draft.files?.[0]);
  expect(messageText(next)).toBe(
    "[Image #1] before [File #2] after\n[Image #3]\n\nSource\n1. First\n2. Second\nline",
  );
  const withoutList = editFiles(next, next.text.split("\n\n")[0], [
    "source",
    "code",
    "copy",
  ]);
  expect(withoutList.files).toEqual(next.files);
  expect(messageText(withoutList)).toEndWith("[Image #3]");
  expect(draft.files?.length).toBe(2);
});

test("annotation capacity uses wire length, aggregate bytes, count and ambiguous send states", () => {
  for (const status of ["unknownCreate", "unknownSend", "sending"] as const)
    expect(annotationLimit({ text: "", status }, "heading", [])).toBe(
      "annotations.unavailable",
    );
  for (const files of [
    Array(maxFiles).fill(copy),
    [{ ...copy, size: maxBytes }],
  ])
    expect(annotationLimit({ ...blankDraft, files }, "heading", [])).toBe(
      "annotations.full",
    );
  const full = { ...blankDraft, text: "a".repeat(4080) };
  expect(annotationLimit(full, "heading", [])).toBe("annotations.noRoom");
  expect(() => annotatedDraft(full, copy, "x", [notes[0]])).toThrow(
    "annotations.tooLong",
  );
  expect(() => annotatedDraft(blankDraft, copy, "x", [])).toThrow();
});

test("removing the project source keeps the copy scoped and the skill offset correct", async () => {
  const project = {
    nodeId: "host",
    projectId: "atlas",
    path: "design/chart.png",
  };
  const source = { ...copy, id: "original", name: "chart.png", project };
  const draft: Draft = {
    ...blankDraft,
    text: `${inlineFile} $review`,
    files: [source],
    skills: {
      scope: skillScope("host", "atlas", "codex"),
      items: [{ name: "review", start: 2 }],
    },
  };
  const next = annotatedDraft(draft, copy, source.name, notes, source);
  expect(next.files?.[0]).toBe(source);
  expect(next.files?.[1].project).toEqual({
    nodeId: "host",
    projectId: "atlas",
  });
  expect(submittedSkills(next)).toEqual([
    { name: "review", start: "[Image #1] ".length },
  ]);
  const remaining = removeFile(next, 0);
  expect(submittedSkills(remaining)).toEqual([{ name: "review", start: 1 }]);
  expect(() =>
    annotatedDraft(remaining, copy, source.name, notes, source),
  ).toThrow("annotations.changed");
  expect(fileScopeMismatch(remaining.files, "host", "atlas")).toBe(false);

  // The attachment alone must block the wrong destination, even without a skill.
  const isolated = { ...remaining, skills: undefined };
  for (const [node, projectId] of [
    ["other", "atlas"],
    ["host", "elsewhere"],
  ]) {
    expect(fileScopeMismatch(isolated.files, node, projectId)).toBe(true);
    const result = await submitDraft(
      async () => {
        throw Error("Unexpected dispatch");
      },
      node,
      null,
      isolated,
      () => {},
      undefined,
      projectId,
    );
    expect(result).toBe(isolated);
  }
});
