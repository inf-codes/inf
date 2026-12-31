import { expect, test } from "bun:test";
import type { GitHubContext } from "../graphql";
import { work } from "../work";
import {
  initialFilter,
  parseSearch,
  projectMatches,
  searchText,
} from "../work-filter";

test("the project picker matches names, paths and GitHub repository names", () => {
  const project = { name: "Mobile", path: "/Code/Inf", repo: "org/app" };
  for (const needle of [" ", " mobile ", "code/inf", "ORG/APP"])
    expect(projectMatches(project, needle)).toBe(true);
  expect(projectMatches(project, "unrelated")).toBe(false);
});

test("kind and state qualifiers round trip independently of quoted search terms", () => {
  expect(searchText(initialFilter)).toBe("is:pr is:open");
  expect(parseSearch("", "issue")).toEqual({
    kind: "issue",
    state: "ANY",
    query: "",
  });
  const query = 'label:"good  first issue" "use is:pr or is:merged" author:@me';
  const filter = parseSearch(` tYpe:iSSue  ${query}  STATE:cLoSeD `, "pr");
  expect(filter).toEqual({ kind: "issue", state: "CLOSED", query });
  expect(parseSearch(searchText(filter), "pr")).toEqual(filter);
  expect(parseSearch('is:merged "is:open" IS:PR', "issue")).toEqual({
    kind: "pr",
    state: "MERGED",
    query: '"is:open"',
  });
});

test("invalid operators and quotes survive editing and fail before any host call", async () => {
  for (const query of [
    "type:open",
    "state:pr",
    "type:merged",
    "state:issue",
    "label:",
    'label:""',
    'label:"is:issue is:merged',
    '"is:issue is:merged',
    'word" is:issue',
    '"word"suffix',
    'prefix"word"',
    "repo:outside/other",
    "OR another",
  ]) {
    const filter = parseSearch(`is:pr is:open ${query}`, "issue");
    expect(filter).toEqual({ ...initialFilter, query });
    expect(parseSearch(searchText(filter), "issue")).toEqual(filter);
    await expect(
      work(
        {} as GitHubContext,
        { ...filter, repos: ["org/code"] },
        filter.kind,
        null,
      ),
    ).rejects.toMatchObject({ code: "invalid_params" });
  }
});

test("merged issues are rejected instead of silently showing every status", async () => {
  const filter = parseSearch("is:issue is:merged", "pr");
  expect(filter).toEqual({ kind: "issue", state: "MERGED", query: "" });
  await expect(
    work(
      {} as GitHubContext,
      { ...filter, repos: ["org/code"] },
      filter.kind,
      null,
    ),
  ).rejects.toMatchObject({ code: "invalid_params" });
});
