// Offline tests of the state changes (INC-26 O1–O3): what scripts/submission.ts writes to data/submissions.json and
// .local/verdict.json, what the workflow's comment/close step calls, and what the workflow's e-mail check (O3,
// `npm run check:data`) does when the data files contain an address. The real script and the real workflow text are
// run in a temporary folder with a fake GitHub API; nothing is sent to GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Submission } from "../src/submission.ts";

const root = resolve(".");
const script = join(root, "scripts/submission.ts");
const preload = pathToFileURL(join(root, "tests/fixtures/fakeGithubFetch.ts")).href;

/** A child process must not inherit the test runner's own channel variables */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.GITHUB_TOKEN;
  return env;
}

const ghRepo = (full_name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  full_name,
  owner: { login: full_name.split("/")[0] },
  private: false,
  disabled: false,
  description: "A tool for agents",
  topics: ["mcp-server"],
  ...extra,
});
const fakeRepos = {
  "alice/tool": ghRepo("alice/tool"),
  "acme/thing": ghRepo("Acme/Thing"),
  "bad/grab": ghRepo("bad/grab", { description: "Discord token grabber" }),
  "secret/repo": ghRepo("secret/repo", { private: true }),
};
const formBody = (repo: string, type: string): string => `### Repository\n\n${repo}\n\n### Type\n\n${type}\n`;
const stored = (repo: string, type: Submission["type"], issue: number): Submission => ({ repo, type, issue, by_owner: true, submitted_at: "2026-12-01T00:00:00.000Z" });

interface Result {
  status: number | null;
  output: string;
  submissions: Submission[];
  verdict: { accepted: boolean; comment: string | null } | null;
}

/** Run scripts/submission.ts for one issue event in a new folder that holds the given data/submissions.json */
async function runScript(before: Submission[] | null, issue: { number: number; author: string; title?: string; body: string }): Promise<Result> {
  const dir = await mkdtemp(join(tmpdir(), "kickindata-submission-"));
  try {
    await mkdir(join(dir, "config"));
    await mkdir(join(dir, "data"));
    await cp(join(root, "config/ban-risk.json"), join(dir, "config/ban-risk.json"));
    if (before !== null) await writeFile(join(dir, "data/submissions.json"), JSON.stringify(before, null, 2) + "\n");
    const event = { action: "opened", issue: { number: issue.number, title: issue.title ?? "Submit: x", body: issue.body, user: { login: issue.author }, labels: [{ name: "submission" }] } };
    await writeFile(join(dir, "event.json"), JSON.stringify(event));
    const r = spawnSync(process.execPath, ["--import", preload, script], {
      cwd: dir,
      encoding: "utf8",
      env: childEnv({ GITHUB_EVENT_PATH: join(dir, "event.json"), FAKE_GITHUB_REPOS: JSON.stringify(fakeRepos) }),
    });
    const verdictText = await readFile(join(dir, ".local/verdict.json"), "utf8").catch(() => null);
    return {
      status: r.status,
      output: `${r.stdout}${r.stderr}`,
      submissions: JSON.parse(await readFile(join(dir, "data/submissions.json"), "utf8")) as Submission[],
      verdict: verdictText === null ? null : (JSON.parse(verdictText) as Result["verdict"]),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("script: an accepted issue is added to data/submissions.json (five fields, sorted by issue) and gets a comment", async () => {
  const before = [stored("Acme/Thing", "cli", 9)];
  const r = await runScript(before, { number: 7, author: "Alice", body: formBody("https://github.com/alice/tool", "mcp_server") });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.submissions.map((s) => s.issue), [7, 9]);
  assert.deepEqual(r.submissions[1], before[0], "the other entry is unchanged");
  const added = r.submissions[0] as Submission;
  assert.deepEqual(Object.keys(added).sort(), ["by_owner", "issue", "repo", "submitted_at", "type"]);
  assert.deepEqual({ ...added, submitted_at: "" }, { repo: "alice/tool", type: "mcp_server", issue: 7, by_owner: true, submitted_at: "" });
  assert.ok(!Number.isNaN(Date.parse(added.submitted_at)));
  assert.equal(r.verdict?.accepted, true);
  assert.match(r.verdict?.comment ?? "", /Received: `alice\/tool` \(mcp_server\)/);
});

test("script: without a data/submissions.json file the first accepted issue creates it; by_owner is false for another author", async () => {
  const r = await runScript(null, { number: 2, author: "bob", body: formBody("acme/thing", "cli") });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.submissions.map((s) => [s.repo, s.type, s.issue, s.by_owner]), [["Acme/Thing", "cli", 2, false]]);
});

test("script: a not accepted issue leaves the stored entries as they were and writes the rule id for the comment", async () => {
  const before = [stored("Acme/Thing", "cli", 3)];
  const cases: [string, string][] = [
    [formBody("bad/grab", "cli"), "malware"],
    [formBody("alice/tool", "skill") + "\nfree keygen here", "piracy"],
    [formBody("https://gitlab.com/a/b", "skill"), "not-a-github-repo"],
    [formBody("alice/tool", "website"), "unknown-type"],
    [formBody("secret/repo", "skill"), "not-public"],
    [formBody("missing/repo", "skill"), "not-public"],
    [formBody("acme/thing", "skill"), "duplicate"],
  ];
  for (const [body, rule] of cases) {
    const r = await runScript(before, { number: 11, author: "x", body });
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(r.submissions, before, rule);
    assert.equal(r.verdict?.accepted, false, rule);
    assert.match(r.verdict?.comment ?? "", new RegExp(`^Not accepted \\(rule \`${rule}\`\\)`), rule);
  }
});

test("script: an edited issue that is no longer accepted has its entry removed; other entries stay", async () => {
  const before = [stored("Acme/Thing", "cli", 3), stored("alice/tool", "skill", 7)];
  const r = await runScript(before, { number: 7, author: "alice", body: formBody("alice/tool", "website") });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.submissions, [before[0]]);
  assert.equal(r.verdict?.accepted, false);
});

test("script: an edited issue with a new type replaces its own entry; the same repo and type keep the stored time and get no second comment", async () => {
  const before = [stored("alice/tool", "skill", 7)];
  const changed = await runScript(before, { number: 7, author: "alice", body: formBody("alice/tool", "plugin") });
  assert.equal(changed.status, 0, changed.output);
  assert.deepEqual(changed.submissions.map((s) => [s.repo, s.type, s.issue]), [["alice/tool", "plugin", 7]]);
  assert.notEqual(changed.submissions[0]?.submitted_at, before[0]?.submitted_at);
  assert.match(changed.verdict?.comment ?? "", /Received/);

  const same = await runScript(before, { number: 7, author: "alice", body: formBody("alice/tool", "skill") });
  assert.equal(same.status, 0, same.output);
  assert.deepEqual(same.submissions, before);
  assert.deepEqual(same.verdict, { accepted: true, comment: null });
});

// ───── The workflow's comment/close step, run with a fake GitHub client ─────

/** The text of a step's `script: |` block in a workflow file */
function stepScript(workflow: string, stepName: string): string {
  const lines = workflow.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${stepName}`);
  assert.ok(at >= 0, `step "${stepName}" exists`);
  const start = lines.findIndex((l, i) => i > at && l.trim() === "script: |");
  assert.ok(start >= 0, "the step has a script");
  const indent = (lines[start + 1] ?? "").length - (lines[start + 1] ?? "").trimStart().length;
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== "" && l.length - l.trimStart().length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join("\n");
}

type Call = [string, Record<string, unknown>];

async function runCommentStep(verdict: { accepted: boolean; comment: string | null }): Promise<Call[]> {
  const script = stepScript(await readFile(".github/workflows/submission.yml", "utf8"), "Comment, and close when not accepted");
  const calls: Call[] = [];
  const github = {
    rest: {
      issues: {
        createComment: async (args: Record<string, unknown>): Promise<void> => void calls.push(["createComment", args]),
        update: async (args: Record<string, unknown>): Promise<void> => void calls.push(["update", args]),
      },
    },
  };
  const context = { repo: { owner: "Shomiko", repo: "kickinDATA" }, payload: { issue: { number: 12 } } };
  const fakeRequire = (name: string): unknown => {
    assert.equal(name, "fs");
    return {
      readFileSync: (path: string): string => {
        assert.equal(path, ".local/verdict.json");
        return JSON.stringify(verdict);
      },
    };
  };
  const AsyncFunction = (async (): Promise<void> => undefined).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<void>;
  await new AsyncFunction("github", "context", "require", script)(github, context, fakeRequire);
  return calls;
}

test("workflow step: an accepted verdict posts one comment and does not close the issue", async () => {
  const where = { owner: "Shomiko", repo: "kickinDATA", issue_number: 12 };
  assert.deepEqual(await runCommentStep({ accepted: true, comment: "Received" }), [["createComment", { ...where, body: "Received" }]]);
});

test("workflow step: a not accepted verdict posts one comment and closes the issue as not planned", async () => {
  const where = { owner: "Shomiko", repo: "kickinDATA", issue_number: 12 };
  assert.deepEqual(await runCommentStep({ accepted: false, comment: "Not accepted (rule `duplicate`)" }), [
    ["createComment", { ...where, body: "Not accepted (rule `duplicate`)" }],
    ["update", { ...where, state: "closed", state_reason: "not_planned" }],
  ]);
});

test("workflow step: an unchanged accepted verdict (comment null) makes no call", async () => {
  assert.deepEqual(await runCommentStep({ accepted: true, comment: null }), []);
});

// ───── The e-mail check the harvest workflow runs between the harvest and the commit (O3, N09) ─────

/** Run `npm run check:data`'s own command in a folder whose data/ holds the given file */
async function runDataCheck(fileText: string): Promise<{ status: number | null; output: string }> {
  const pkg = JSON.parse(await readFile("package.json", "utf8")) as { scripts: Record<string, string> };
  const command = pkg.scripts["check:data"];
  assert.ok(command, "package.json has a check:data script");
  const dir = await mkdtemp(join(tmpdir(), "kickindata-o3-"));
  try {
    await mkdir(join(dir, "config"));
    await mkdir(join(dir, "data/registry"), { recursive: true });
    await mkdir(join(dir, "tests"));
    await cp(join(root, "config/ban-risk.json"), join(dir, "config/ban-risk.json"));
    await cp(join(root, "src"), join(dir, "src"), { recursive: true });
    await cp(join(root, "tests/submission.test.ts"), join(dir, "tests/submission.test.ts"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(join(dir, "data/registry/registry-001.json"), fileText);
    const r = spawnSync(command, { cwd: dir, shell: true, encoding: "utf8", env: childEnv({}) });
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("O3 in the harvest workflow: the check fails on a new data file with an e-mail address and passes without one", async () => {
  const withAddress = await runDataCheck(JSON.stringify([{ name: "io.github.x/y", description: "write to someone@example.com" }]));
  assert.notEqual(withAddress.status, 0, "an address in data/ fails the check");
  assert.match(withAddress.output, /data\/registry\/registry-001\.json/);
  assert.match(withAddress.output, /# pass 0\n/);
  assert.match(withAddress.output, /# fail 1\n/);

  const clean = await runDataCheck(JSON.stringify([{ name: "io.github.x/y", description: "write to [email]" }]));
  assert.equal(clean.status, 0, clean.output);
  assert.match(clean.output, /# pass 1\n/, "exactly the O3 test ran");
  assert.match(clean.output, /# fail 0\n/);
});

test("O3 in the harvest workflow: the check step is after the harvest step and before the commit step", async () => {
  const steps = [...(await readFile(".github/workflows/harvest.yml", "utf8")).matchAll(/^ {6}- (?:name: (.+)|uses: (.+))\n(?: {8}.*\n)*/gm)];
  const names = steps.map((m) => m[1] ?? m[2] ?? "");
  const harvestAt = names.indexOf("harvest");
  const checkAt = steps.findIndex((m) => /^ {8}run: npm run check:data$/m.test(m[0]));
  const commitAt = names.indexOf("commit");
  assert.ok(harvestAt >= 0 && commitAt >= 0 && checkAt >= 0, names.join(" | "));
  assert.ok(harvestAt < checkAt && checkAt < commitAt, names.join(" | "));
  const check = steps[checkAt]?.[0] ?? "";
  assert.equal(/continue-on-error|\|\| true|if:/.test(check), false, "the step can fail the job");
});
