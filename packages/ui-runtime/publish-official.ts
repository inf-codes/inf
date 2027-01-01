import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { folder, readFeed, readIndex, verifier } from "./official-feed";

const repo = "inf-codes/inf";
const prefix = "automation/official-plugins";
function api(path: string, method = "GET", data?: object) {
  const result = Bun.spawnSync(
    [
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      method,
      `repos/${repo}/${path}`,
      ...(data ? ["--input", "-"] : []),
    ],
    { stdin: data ? Buffer.from(JSON.stringify(data)) : "ignore" },
  );
  if (result.exitCode) throw Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

// A newer main push can supersede an in-flight PR. Reuse a merged tip by
// fast-forward only, and leave an abandoned or edited branch untouched.
function publishBranch(parent: string, commit: string, request: typeof api) {
  const refs: { ref: string; object: { sha: string } }[] = request(
    `git/matching-refs/heads/${prefix}`,
  );
  const candidates = refs.filter(({ ref }) =>
    /^refs\/heads\/automation\/official-plugins(?:-[a-f0-9]{12})?$/.test(ref),
  );
  for (const { ref, object } of candidates) {
    const compare = request(`compare/${object.sha}...${parent}?per_page=1`);
    if (compare.merge_base_commit.sha !== object.sha) continue;
    request(`git/${ref}`, "PATCH", { sha: commit, force: false });
    return ref.slice("refs/heads/".length);
  }
  const branch = candidates.length
    ? `${prefix}-${parent.slice(0, 12)}`
    : prefix;
  request("git/refs", "POST", { ref: `refs/heads/${branch}`, sha: commit });
  return branch;
}

// Never approve a review or merge an existing PR.
export async function publishPullRequest(
  parent: string,
  commit: string,
  revision: number,
  name: string,
  request = api,
) {
  if (request("git/ref/heads/main").object.sha !== parent)
    throw Error("main advanced while packaging the catalog");
  const branch = publishBranch(parent, commit, request);
  const pr = request("pulls", "POST", {
    title: `Publish official plugins ${revision}`,
    body: `Built from ${parent}. This update contains the signed index and its verified plugin catalog.`,
    head: branch,
    base: "main",
  });
  const path = `pulls/${pr.number}`;
  console.log(`Created https://github.com/${repo}/pull/${pr.number}`);
  const files = request(`${path}/files`);
  if (
    files.length !== 2 ||
    !["index.json", name].every((file) =>
      files.some(
        (entry: { filename: string; status: string }) =>
          entry.filename === `${folder}/${file}` &&
          ["added", "modified"].includes(entry.status),
      ),
    )
  )
    throw Error("Unexpected changes in the catalog pull request");
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = request(path);
    if (
      current.state !== "open" ||
      current.user.login !== "github-actions[bot]" ||
      current.base.ref !== "main" ||
      current.base.sha !== parent ||
      current.head.repo.full_name !== repo ||
      current.head.ref !== branch ||
      current.head.sha !== commit
    )
      throw Error("The generated pull request changed");
    if (current.mergeable === null) {
      await Bun.sleep(1000);
      continue;
    }
    if (
      !current.mergeable ||
      request("git/ref/heads/main").object.sha !== parent
    )
      throw Error("Catalog can no longer be merged into the verified revision");
    const result = request(`${path}/merge`, "PUT", {
      sha: commit,
      merge_method: "merge",
    });
    if (!result.merged)
      throw Error("GitHub did not merge the official catalog");
    console.log(`Published official plugins ${revision} at ${result.sha}`);
    return;
  }
  throw Error("GitHub could not determine catalog mergeability");
}

async function publish() {
  const [directory, mode, extra] = Bun.argv.slice(2);
  if (
    !directory ||
    extra ||
    !["--check", "--publish", "--pull-request"].includes(mode)
  )
    throw Error(
      "Pass the signed catalog directory and --check, --publish or --pull-request",
    );
  const { revision, index, body, sha256 } = await readFeed(resolve(directory));
  const name = `${sha256}.json`;
  const parent = api("git/ref/heads/main").object.sha;
  if (mode === "--pull-request") {
    if (
      process.env.GITHUB_REPOSITORY !== repo ||
      process.env.GITHUB_REF !== "refs/heads/main" ||
      process.env.GITHUB_EVENT_NAME !== "push" ||
      !process.env.GITHUB_SHA
    )
      throw Error(
        "Automatic publication requires a main push in inf-codes/inf",
      );
    if (parent !== process.env.GITHUB_SHA) {
      console.log("Skipping a superseded push to main");
      return;
    }
  }
  const previous = api(`contents/${folder}/index.json?ref=${parent}`);
  const current = readIndex(
    Buffer.from(previous.content, "base64").toString(),
    await verifier(),
  );
  if (
    current.revision >= revision ||
    (mode === "--pull-request" && revision !== current.revision + 1)
  )
    throw Error("Increase the catalog revision");
  if (mode === "--check") {
    console.log(
      `Verified revision ${revision} for main/${folder}. No files uploaded.`,
    );
    return;
  }
  // Start with the exact main tree and upload only these two verified blobs.
  const tree = [
    ["index.json", index],
    [name, body],
  ].map(([path, content]) => ({
    path: `${folder}/${path}`,
    mode: "100644",
    type: "blob",
    sha: api("git/blobs", "POST", { content, encoding: "utf-8" }).sha,
  }));
  const base = api(`git/commits/${parent}`).tree.sha;
  const snapshot = api("git/trees", "POST", { tree, base_tree: base });
  const commit = api("git/commits", "POST", {
    message: `Official plugins ${revision}`,
    tree: snapshot.sha,
    parents: [parent],
  });
  if (mode === "--pull-request") {
    await publishPullRequest(parent, commit.sha, revision, name);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, "merged=true\n");
    return;
  }
  api("git/refs/heads/main", "PATCH", { sha: commit.sha, force: false });
  console.log(`Published official plugins ${revision} at ${commit.sha}`);
}

if (import.meta.main) await publish();
