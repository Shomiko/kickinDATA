// Author submissions: a GitHub issue (form .github/ISSUE_TEMPLATE/submit.yml) names a public GitHub repo and its type.
// One automated check. Risk: ban-risk terms (config/ban-risk.json; what could get this repository or account banned
// under GitHub's terms). Format and duplicates: the Repository field is not a GitHub repo (not-a-github-repo), the Type
// is not in the list (unknown-type), the repo is missing, private or disabled (not-public), or it is already submitted
// (duplicate). No levels, no fact review.
// Accepted submissions are stored in data/submissions.json: repo, type, issue number, whether the issue author owns the
// repo, and the time. Never the issue text, never e-mail addresses.
import { githubApi, HttpError, requestJson } from "./http.ts";
import type { Http } from "./http.ts";
import { validRepo } from "./sources.ts";

/** Component types an author can pick; the same codes as Kickinpon's imported types */
export const submissionTypes = ["mcp_server", "skill", "plugin", "subagent", "hook", "prompt", "doc", "cli"] as const;
export type SubmissionType = (typeof submissionTypes)[number];

export interface Submission {
  /** owner/repo as GitHub spells it */
  repo: string;
  type: SubmissionType;
  issue: number;
  /** true when the issue author is the repo's owner (user or organisation login) */
  by_owner: boolean;
  submitted_at: string;
}

export interface BanRule {
  id: string;
  /** Lower-case words or phrases, matched as whole words */
  terms: string[];
}

export interface IssueInput {
  number: number;
  author: string;
  title: string;
  body: string;
}

/** What GitHub's REST API says about a repo; null = not found or not public */
export interface RepoInfo {
  full_name: string;
  owner: string;
  private: boolean;
  disabled: boolean;
  description: string | null;
  topics: string[];
}

export type Verdict =
  | { accepted: true; submission: Submission }
  | { accepted: false; rule: string; detail: string };

/** Read the two fields of the issue form ("### Repository" and "### Type") */
export function parseIssueForm(body: string): { repo: string | null; type: string | null } {
  const field = (heading: string): string | null => {
    const re = new RegExp(`^###\\s+${heading}\\s*$([\\s\\S]*?)(?=^###\\s|(?![\\s\\S]))`, "mi");
    const m = re.exec(body);
    const text = m?.[1]?.trim() ?? "";
    return text === "" || text === "_No response_" ? null : text;
  };
  return { repo: field("Repository"), type: field("Type") };
}

/** "owner/repo", "https://github.com/owner/repo(.git)(/...)" → owner/repo; anything else → null */
export function repoFromInput(text: string): string | null {
  const t = text.trim().replace(/^<|>$/g, "");
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?(?:[/?#].*)?$/.exec(t);
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return validRepo(repo) ? repo : null;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The first ban-risk rule whose term appears as a whole word in any of the texts */
export function banRiskHit(rules: readonly BanRule[], texts: readonly string[]): { rule: string; term: string } | null {
  const hay = texts.join("\n").toLowerCase().replace(/[-_]+/g, " ");
  for (const rule of rules) {
    for (const term of rule.terms) {
      const t = term.toLowerCase().replace(/[-_]+/g, " ");
      if (new RegExp(`(^|[^a-z0-9])${escape(t)}($|[^a-z0-9])`).test(hay)) return { rule: rule.id, term };
    }
  }
  return null;
}

/** GET /repos/{owner}/{repo}; 404 (missing or private) → null */
export async function fetchRepoInfo(http: Http, repo: string): Promise<RepoInfo | null> {
  try {
    const r = (await requestJson(http, `${githubApi}/repos/${repo}`)) as {
      full_name: string;
      owner: { login: string };
      private: boolean;
      disabled?: boolean;
      description: string | null;
      topics?: string[];
    };
    return { full_name: r.full_name, owner: r.owner.login, private: r.private, disabled: r.disabled ?? false, description: r.description, topics: r.topics ?? [] };
  } catch (error) {
    if (error instanceof HttpError && (error.status === 404 || error.status === 451)) return null;
    throw error;
  }
}

export interface CheckInput {
  issue: IssueInput;
  rules: readonly BanRule[];
  /** Accepted submissions so far (this issue's own entry already removed) */
  existing: readonly Submission[];
  lookup: (repo: string) => Promise<RepoInfo | null>;
  now: string;
}

/** The whole check for one issue */
export async function checkSubmission(input: CheckInput): Promise<Verdict> {
  const { issue, rules } = input;
  const textHit = banRiskHit(rules, [issue.title, issue.body]);
  if (textHit) return { accepted: false, rule: textHit.rule, detail: `the issue text contains "${textHit.term}"` };

  const form = parseIssueForm(issue.body);
  const repo = form.repo === null ? null : repoFromInput(form.repo);
  if (repo === null) return { accepted: false, rule: "not-a-github-repo", detail: "the Repository field is not owner/repo or a github.com link" };
  const type = submissionTypes.find((t) => t === form.type?.trim());
  if (type === undefined) return { accepted: false, rule: "unknown-type", detail: `the Type field must be one of: ${submissionTypes.join(", ")}` };

  const info = await input.lookup(repo);
  if (info === null || info.private || info.disabled) return { accepted: false, rule: "not-public", detail: `${repo} is not a public GitHub repository` };
  const repoHit = banRiskHit(rules, [info.full_name, info.description ?? "", info.topics.join(" ")]);
  if (repoHit) return { accepted: false, rule: repoHit.rule, detail: `the repository's name, description or topics contain "${repoHit.term}"` };

  const same = input.existing.find((s) => s.repo.toLowerCase() === info.full_name.toLowerCase());
  if (same) return { accepted: false, rule: "duplicate", detail: `already submitted in #${same.issue}` };

  return {
    accepted: true,
    submission: {
      repo: info.full_name,
      type,
      issue: issue.number,
      by_owner: issue.author.toLowerCase() === info.owner.toLowerCase(),
      submitted_at: input.now,
    },
  };
}

/** Comment text for the issue; facts only */
export function verdictComment(v: Verdict): string {
  if (v.accepted) {
    return [
      `Received: \`${v.submission.repo}\` (${v.submission.type}) is in \`data/submissions.json\` and will be in the next harvest (every 6 hours).`,
      "When Kickinpon lists it, a comment with the link will be added here; GitHub notifies you.",
    ].join("\n\n");
  }
  return [
    `Not accepted (rule \`${v.rule}\`): ${v.detail}.`,
    "The automated check closes a submission when it contains a term from `config/ban-risk.json` (content that could break GitHub's terms), when the Repository field is not a GitHub repository, when the Type is not in the list, when the repository is not public, or when it is already submitted. Rules: `config/ban-risk.json` and `src/submission.ts`. You can open a new issue.",
  ].join("\n\n");
}
