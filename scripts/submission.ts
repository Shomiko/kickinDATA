// Check one submission issue (from the GitHub Actions event) and update data/submissions.json.
// Writes .local/verdict.json ({ accepted, comment }) for the workflow to post and, when not accepted, close the issue.
// usage: GITHUB_TOKEN=... GITHUB_EVENT_PATH=... node scripts/submission.ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { checkSubmission, fetchRepoInfo, verdictComment } from "../src/submission.ts";
import type { BanRule, Submission } from "../src/submission.ts";

const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as {
  action: string;
  issue: { number: number; title: string; body: string | null; user: { login: string }; labels: { name: string }[] };
};
const issue = event.issue;
const http = { fetch: (url: string, init?: RequestInit) => fetch(url, init), token: process.env.GITHUB_TOKEN, sleep: (ms: number) => sleep(ms).then(() => undefined) };
const rules = (JSON.parse(await readFile("config/ban-risk.json", "utf8")) as { rules: BanRule[] }).rules;
const all = JSON.parse(await readFile("data/submissions.json", "utf8").catch(() => "[]")) as Submission[];
// An edited issue is checked again from scratch
const existing = all.filter((s) => s.issue !== issue.number);

const verdict = await checkSubmission({
  issue: { number: issue.number, author: issue.user.login, title: issue.title, body: issue.body ?? "" },
  rules,
  existing,
  lookup: (repo) => fetchRepoInfo(http, repo),
  now: new Date().toISOString(),
});
const before = all.find((s) => s.issue === issue.number);
const unchanged = verdict.accepted && before !== undefined && before.repo === verdict.submission.repo && before.type === verdict.submission.type;
if (verdict.accepted && unchanged) verdict.submission.submitted_at = before.submitted_at;
const next = verdict.accepted ? [...existing, verdict.submission] : existing;
next.sort((a, b) => a.issue - b.issue);
await writeFile("data/submissions.json", JSON.stringify(next, null, 2) + "\n");
await mkdir(".local", { recursive: true });
await writeFile(".local/verdict.json", JSON.stringify({ accepted: verdict.accepted, comment: unchanged ? null : verdictComment(verdict) }));
console.log(verdict.accepted ? `accepted #${issue.number}: ${verdict.submission.repo}` : `not accepted #${issue.number}: ${verdict.rule}`);
