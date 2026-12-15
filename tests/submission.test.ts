// Offline tests of the submission check (INC-26 O1–O3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { banRiskHit, checkSubmission, parseIssueForm, repoFromInput, verdictComment } from "../src/submission.ts";
import type { BanRule, RepoInfo, Submission } from "../src/submission.ts";

const rules = (JSON.parse(await readFile("config/ban-risk.json", "utf8")) as { rules: BanRule[] }).rules;
const body = (repo: string, type: string): string => `### Repository\n\n${repo}\n\n### Type\n\n${type}\n`;
const info = (full_name: string, extra: Partial<RepoInfo> = {}): RepoInfo => ({
  full_name,
  owner: full_name.split("/")[0] ?? "",
  private: false,
  disabled: false,
  description: "A tool for agents",
  topics: ["mcp-server"],
  ...extra,
});
const repos: Record<string, RepoInfo> = {
  "alice/tool": info("alice/tool"),
  "acme/thing": info("Acme/Thing"),
  "bad/grab": info("bad/grab", { description: "Discord token grabber" }),
  "bad/nsfw": info("bad/nsfw", { topics: ["nsfw", "mcp-server"] }),
  "secret/repo": info("secret/repo", { private: true }),
};
const lookup = async (repo: string): Promise<RepoInfo | null> => repos[repo.toLowerCase()] ?? null;
const now = "2026-12-15T00:00:00.000Z";
const issue = (n: number, author: string, b: string, title = "Submit: x") => ({ number: n, author, title, body: b });

test("form parsing and repo links", () => {
  assert.deepEqual(parseIssueForm(body("alice/tool", "skill")), { repo: "alice/tool", type: "skill" });
  assert.deepEqual(parseIssueForm("### Repository\n\n_No response_\n\n### Type\n\ncli"), { repo: null, type: "cli" });
  assert.equal(repoFromInput("https://github.com/alice/tool.git"), "alice/tool");
  assert.equal(repoFromInput("https://github.com/alice/tool/tree/main/x"), "alice/tool");
  assert.equal(repoFromInput("<https://www.github.com/alice/tool>"), "alice/tool");
  assert.equal(repoFromInput("https://gitlab.com/alice/tool"), null);
  assert.equal(repoFromInput("alice"), null);
});

test("O2: an accepted submission records repo, type, issue, owner fact and time", async () => {
  const v = await checkSubmission({ issue: issue(7, "Alice", body("https://github.com/alice/tool", "mcp_server")), rules, existing: [], lookup, now });
  assert.deepEqual(v, { accepted: true, submission: { repo: "alice/tool", type: "mcp_server", issue: 7, by_owner: true, submitted_at: now } });
  const other = await checkSubmission({ issue: issue(8, "bob", body("acme/thing", "cli")), rules, existing: [], lookup, now });
  assert.ok(other.accepted && other.submission.repo === "Acme/Thing" && !other.submission.by_owner);
  assert.match(verdictComment(v), /Received/);
});

test("O1: ban-risk terms, non-public repos, bad fields and duplicates are not accepted, with the rule id", async () => {
  const cases: [string, string, string][] = [
    [body("bad/grab", "cli"), "Submit: x", "malware"],
    [body("bad/nsfw", "mcp_server"), "Submit: x", "sexual-content"],
    [body("alice/tool", "skill") + "\nfree keygen here", "Submit: x", "piracy"],
    [body("alice/tool", "skill"), "Submit: doxxing kit", "personal-data"],
    [body("secret/repo", "skill"), "Submit: x", "not-public"],
    [body("missing/repo", "skill"), "Submit: x", "not-public"],
    [body("https://gitlab.com/a/b", "skill"), "Submit: x", "not-a-github-repo"],
    [body("alice/tool", "website"), "Submit: x", "unknown-type"],
  ];
  for (const [b, title, rule] of cases) {
    const v = await checkSubmission({ issue: issue(9, "x", b, title), rules, existing: [], lookup, now });
    assert.equal(v.accepted, false, rule);
    if (!v.accepted) {
      assert.equal(v.rule, rule);
      assert.match(verdictComment(v), new RegExp(`rule \`${rule}\``));
    }
  }
  const existing: Submission[] = [{ repo: "alice/tool", type: "skill", issue: 3, by_owner: true, submitted_at: now }];
  const dup = await checkSubmission({ issue: issue(10, "y", body("Alice/Tool", "skill")), rules, existing, lookup, now });
  assert.ok(!dup.accepted && dup.rule === "duplicate" && dup.detail.includes("#3"));
});

test("ban-risk terms match whole words only", () => {
  assert.equal(banRiskHit(rules, ["A ratatouille recipe server"]), null);
  assert.equal(banRiskHit(rules, ["Crack the coding interview"]), null);
  assert.equal(banRiskHit(rules, ["rat-builder"])?.rule, "malware");
  assert.equal(banRiskHit(rules, ["XXX"])?.rule, "sexual-content");
});

test("O3: no e-mail addresses anywhere under data/", async () => {
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) out.push(...(await walk(p)));
      else out.push(p);
    }
    return out;
  };
  for (const file of await walk("data")) {
    const text = await readFile(file, "utf8");
    assert.equal(emailRe.test(text), false, file);
  }
});
