// 从两个来源取元数据：GitHub 主题搜索（REST）、仓库事实（GraphQL，每次 50 个）、官方 MCP Registry 服务列表。
// Fetch metadata from both sources: GitHub topic search (REST), repo facts (GraphQL, 50 per query), Registry listing.
import { githubApi, registryApi, requestJson } from "./http.ts";
import type { Http } from "./http.ts";
import { pickReleases, releaseFields } from "./versions.ts";
import type { FoundVersion, ReleaseNode } from "./versions.ts";

// ───── GitHub ─────

/** 搜索接口每页 100 条；每次查询最多给 1000 条结果（接口本身的限制）/ 100 per page; at most 1000 results per query */
const searchPageSize = 100;
const searchMaxResults = 1000;
/** 搜索接口每分钟 30 次：每页之间等 2.5 秒 / search allows 30 requests a minute */
const searchPauseMs = 2500;

interface SearchResponse {
  total_count: number;
  items: { full_name: string; stargazers_count?: number }[];
}

interface RangeResult {
  total: number;
  repos: string[];
  topStars: number | null;
}

/**
 * 一次搜索查询（`stars` 是 GitHub 的星标条件，例如 `>=500` 或 `500..800`）。总数不超过 1000 时读完所有页；超过时 `all` 为假就只读第一页（这一段会被拆开）。
 * One search query (`stars` is a GitHub star qualifier such as `>=500` or `500..800`). Reads every page while the
 * total fits in 1000; without `all`, stops after the first page when it does not (the range will be split).
 */
async function searchRange(http: Http, topic: string, stars: string, all: boolean, first: boolean): Promise<RangeResult> {
  const repos: string[] = [];
  const q = encodeURIComponent(`topic:${topic} stars:${stars}`);
  let total = 0;
  let topStars: number | null = null;
  for (let page = 1; page <= searchMaxResults / searchPageSize; page += 1) {
    if (page > 1 || !first) await http.sleep(searchPauseMs);
    const url = `${githubApi}/search/repositories?q=${q}&sort=stars&order=desc&per_page=${searchPageSize}&page=${page}`;
    const data = (await requestJson(http, url, { headers: { accept: "application/vnd.github+json" } })) as SearchResponse;
    if (page === 1) {
      total = data.total_count;
      topStars = data.items[0]?.stargazers_count ?? null;
    }
    repos.push(...data.items.map((i) => i.full_name));
    if (data.items.length < searchPageSize || (!all && total > searchMaxResults)) break;
  }
  return { total, repos, topStars };
}

/**
 * 带某个主题、星标 ≥ minStars 的全部仓库（owner/repo）。不设数量上限（PO 2026-12-14）：一次查询超过 1000 条结果时，
 * 按星标区间对半拆开再查，直到每段都不超过 1000 条。只有同一个星标数就超过 1000 个仓库时才会漏，`note` 会写明。
 * Every repo with a topic and enough stars. No cap (PO 2026-12-14): when a query has more than 1000 results, the star
 * range is split in half until each part fits. Only more than 1000 repos with the very same star count could be
 * missed; `note` says so.
 */
export async function searchTopic(
  http: Http,
  topic: string,
  minStars: number,
  note: (line: string) => void = () => undefined,
): Promise<string[]> {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (repos: readonly string[]): void => {
    for (const r of repos) {
      if (seen.has(r)) continue;
      seen.add(r);
      out.push(r);
    }
  };
  const first = await searchRange(http, topic, `>=${minStars}`, false, true);
  if (first.total <= searchMaxResults || first.topStars === null) {
    add(first.repos);
    return out;
  }
  // 星标最高的仓库以上的部分（查询之间星标可能变化）/ anything above the top star count (stars move between queries)
  add((await searchRange(http, topic, `>${first.topStars}`, true, false)).repos);
  const ranges: [number, number][] = [[minStars, first.topStars]];
  while (ranges.length > 0) {
    const [lo, hi] = ranges.pop() as [number, number];
    const part = await searchRange(http, topic, `${lo}..${hi}`, lo === hi, false);
    if (part.total <= searchMaxResults) {
      add(part.repos);
    } else if (lo === hi) {
      add(part.repos);
      note(`GitHub topic:${topic} stars:${lo} has ${part.total} repos; the search API gives 1000`);
    } else {
      const mid = Math.floor((lo + hi) / 2);
      ranges.push([mid + 1, hi], [lo, mid]);
    }
  }
  return out;
}

/** GraphQL 返回的仓库事实 / Repository facts from GraphQL */
export interface RepoFacts {
  /** 规范名（改名后是新名字）/ canonical owner/repo (the new name after a rename) */
  repo: string;
  url: string;
  description: string | null;
  stars: number;
  forks: number;
  watchers: number;
  open_issues: number;
  license_spdx: string | null;
  created_at: string;
  pushed_at: string | null;
  archived: boolean;
  fork: boolean;
  /** INC-09：最新正式版和更晚的预发布版（同一次查询取得）/ latest stable and newer pre-release, same query */
  releases: FoundVersion[];
  /** INC-25：仓库的 GitHub 主题（小写，按名称排序）/ the repo's GitHub topics, lower-case and sorted */
  topics: string[];
}

const repoBatch = 50;
/** INC-25：每个仓库读前 30 个主题（GitHub 允许最多 20 个，留余量）/ topics read per repo (GitHub allows 20) */
const maxTopics = 30;
/** 只查星标的轻量查询每次 100 个 / light star-only queries take 100 repos each */
const lightBatch = 100;
const ownerRe = /^[A-Za-z0-9-]+$/;
const nameRe = /^[A-Za-z0-9._-]+$/;
const spdxRe = /^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$/;

const repoFields = `nameWithOwner url description stargazerCount forkCount isArchived isFork pushedAt createdAt
  licenseInfo { spdxId } watchers { totalCount } issues(states: OPEN) { totalCount } pullRequests(states: OPEN) { totalCount }
  repositoryTopics(first: ${maxTopics}) { nodes { topic { name } } }
  ${releaseFields}`;

interface GraphqlRepo {
  nameWithOwner: string;
  url: string;
  description: string | null;
  stargazerCount: number;
  forkCount: number;
  isArchived: boolean;
  isFork: boolean;
  pushedAt: string | null;
  createdAt: string;
  licenseInfo: { spdxId: string | null } | null;
  watchers: { totalCount: number };
  issues: { totalCount: number };
  pullRequests: { totalCount: number };
  releases?: { nodes: ReleaseNode[] } | null;
  repositoryTopics?: { nodes: { topic: { name: string } }[] } | null;
}

interface GraphqlResponse<T> {
  data?: Record<string, T | null> | null;
  errors?: { type?: string; path?: (string | number)[]; message?: string }[];
}

/** 每次查询之间停 1 秒，GraphQL 不并发 / 1 s between queries, never concurrent */
const graphqlPauseMs = 1000;
/** 被限流时最多等多久（毫秒）/ the longest wait when rate-limited */
const maxRateLimitWaitMs = 65 * 60 * 1000;

/**
 * 一批仓库的 GraphQL 查询。NOT_FOUND = 仓库不存在或不公开；RATE_LIMITED 时等到额度恢复再试；其他错误让任务失败。
 * One batched GraphQL query. NOT_FOUND = gone or not public; RATE_LIMITED waits for the reset; anything else fails.
 */
async function graphqlRepos<T>(http: Http, batch: readonly string[], fields: string): Promise<(T | null)[]> {
  const parts = batch.map((repo, j) => {
    const [owner, name] = repo.split("/") as [string, string];
    return `r${j}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields} }`;
  });
  const body = JSON.stringify({ query: `query {\n${parts.join("\n")}\n  rateLimit { remaining resetAt }\n}` });
  for (let attempt = 0; ; attempt += 1) {
    const data = (await requestJson(http, `${githubApi}/graphql`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
    })) as GraphqlResponse<T> & { data?: { rateLimit?: { remaining: number; resetAt: string } } | null };
    const errors = data.errors ?? [];
    if (errors.some((e) => e.type === "RATE_LIMITED") && attempt < 2) {
      const reset = Date.parse((data.data?.rateLimit as { resetAt?: string } | undefined)?.resetAt ?? "");
      const wait = Number.isNaN(reset) ? 60 * 60 * 1000 : Math.max(reset - Date.now(), 0) + 5000;
      if (wait > maxRateLimitWaitMs) throw new Error("GitHub GraphQL rate limit: reset too far away");
      await http.sleep(wait);
      continue;
    }
    const bad = errors.filter((e) => e.type !== "NOT_FOUND");
    if (bad.length > 0) throw new Error(`GitHub GraphQL error: ${bad.map((e) => e.message ?? e.type).join("; ")}`);
    return batch.map((_, j) => (data.data?.[`r${j}`] as T | null | undefined) ?? null);
  }
}

/** 合法的 owner/repo 才查询 / only well-formed owner/repo names are queried */
export function validRepo(repo: string): boolean {
  const [owner, name, extra] = repo.split("/");
  return extra === undefined && owner !== undefined && name !== undefined && ownerRe.test(owner) && nameRe.test(name);
}

function toFacts(r: GraphqlRepo): RepoFacts {
  const spdx = r.licenseInfo?.spdxId ?? null;
  return {
    repo: r.nameWithOwner,
    url: r.url,
    description: r.description,
    stars: r.stargazerCount,
    forks: r.forkCount,
    watchers: r.watchers.totalCount,
    open_issues: r.issues.totalCount + r.pullRequests.totalCount,
    // GitHub 认不出许可证时是 NOASSERTION：按"没写"处理 / NOASSERTION means GitHub could not tell
    license_spdx: spdx && spdx !== "NOASSERTION" && spdxRe.test(spdx) ? spdx : null,
    created_at: r.createdAt,
    pushed_at: r.pushedAt,
    archived: r.isArchived,
    fork: r.isFork,
    releases: pickReleases(r.releases?.nodes),
    topics: [...new Set((r.repositoryTopics?.nodes ?? []).map((n) => n.topic.name.toLowerCase()))].sort(),
  };
}

/**
 * 批量查仓库事实。键 = 小写的 owner/repo；值为 null = 仓库不存在或不公开（被删除、改为私有）。
 * Batch-query repo facts. Key = lower-case owner/repo; null = the repo is gone or not public.
 */
export async function fetchRepoFacts(http: Http, repos: readonly string[]): Promise<Map<string, RepoFacts | null>> {
  const out = new Map<string, RepoFacts | null>();
  const wanted = [...new Set(repos.map((r) => r.toLowerCase()))].sort();
  for (const repo of wanted) if (!validRepo(repo)) out.set(repo, null);
  const valid = wanted.filter(validRepo);
  for (let i = 0; i < valid.length; i += repoBatch) {
    if (i > 0) await http.sleep(graphqlPauseMs);
    const batch = valid.slice(i, i + repoBatch);
    const rows = await graphqlRepos<GraphqlRepo>(http, batch, repoFields);
    batch.forEach((repo, j) => {
      const r = rows[j] ?? null;
      out.set(repo, r === null ? null : toFacts(r));
    });
  }
  return out;
}

/** 轻量结果：只有规范名和星标（Registry 的几万个仓库先用它筛）/ light result: canonical name and stars only */
export interface RepoStars {
  repo: string;
  stars: number;
}

/**
 * 只查星标（不含子连接，查询成本低）。Registry 指向的仓库有几万个，先用它筛出星标够的，再查完整事实。
 * Stars only (no nested connections, so each query is cheap). Used to narrow the tens of thousands of Registry repos.
 */
export async function fetchRepoStars(http: Http, repos: readonly string[]): Promise<Map<string, RepoStars | null>> {
  const out = new Map<string, RepoStars | null>();
  const wanted = [...new Set(repos.map((r) => r.toLowerCase()))].sort();
  for (const repo of wanted) if (!validRepo(repo)) out.set(repo, null);
  const valid = wanted.filter(validRepo);
  for (let i = 0; i < valid.length; i += lightBatch) {
    if (i > 0) await http.sleep(graphqlPauseMs);
    const batch = valid.slice(i, i + lightBatch);
    const rows = await graphqlRepos<{ nameWithOwner: string; stargazerCount: number }>(http, batch, "nameWithOwner stargazerCount");
    batch.forEach((repo, j) => {
      const r = rows[j] ?? null;
      out.set(repo, r === null ? null : { repo: r.nameWithOwner, stars: r.stargazerCount });
    });
  }
  return out;
}

// ───── 官方 MCP Registry / Official MCP Registry ─────

export const registryMetaKey = "io.modelcontextprotocol.registry/official";

interface RegistryMeta {
  status?: string;
  isLatest?: boolean;
  publishedAt?: string;
  updatedAt?: string;
}

interface RegistryEntry {
  server: {
    name: string;
    version: string;
    description?: string;
    repository?: { url?: string; source?: string };
    /** INC-10：Registry 自己给的安装方式，原样保存 / the Registry's own install info, kept verbatim */
    packages?: unknown[];
    remotes?: unknown[];
  };
  _meta: Record<string, RegistryMeta | undefined>;
}

interface RegistryListResponse {
  servers: RegistryEntry[];
  metadata?: { nextCursor?: string | null };
}

/** Registry 里一个服务的最新版本 / The latest version of one Registry server */
export interface RegistryServer {
  name: string;
  version: string;
  description: string | null;
  status: string;
  is_latest: boolean;
  updated_at: string;
  published_at: string | null;
  repository_url: string | null;
  repository_source: string | null;
  /** INC-10：Registry 返回的 packages、remotes 原文（没有为 null），本站不加工 / verbatim, null when absent */
  packages: unknown[] | null;
  remotes: unknown[] | null;
}

function toServer(entry: RegistryEntry): RegistryServer | null {
  const meta = entry._meta[registryMetaKey];
  if (!meta?.status || !meta.updatedAt) return null;
  return {
    name: entry.server.name,
    version: entry.server.version,
    description: entry.server.description ?? null,
    status: meta.status,
    is_latest: meta.isLatest === true,
    updated_at: meta.updatedAt,
    published_at: meta.publishedAt ?? null,
    repository_url: entry.server.repository?.url ?? null,
    repository_source: entry.server.repository?.source ?? null,
    packages: Array.isArray(entry.server.packages) ? structuredClone(entry.server.packages) : null,
    remotes: Array.isArray(entry.server.remotes) ? structuredClone(entry.server.remotes) : null,
  };
}

/** 每页之间停 1 秒（条款要求"规律但不频繁"）/ 1 s between pages: "regular but infrequent" */
const registryPauseMs = 1000;

/**
 * 全部服务的最新版本（含已删除的，用来发现 deleted 状态）。给了 updatedSince 就只取那之后有更新的（每天增量导入）。
 * The latest version of every server, deleted ones included so a deleted status is noticed. With updatedSince, only
 * servers updated after that time (the daily incremental import).
 */
export async function listRegistry(http: Http, updatedSince?: string): Promise<RegistryServer[]> {
  const out: RegistryServer[] = [];
  let cursor: string | null = null;
  // 不设页数上限（PO 2026-12-14），一直读到没有下一页；同一个游标重复出现才停，防止死循环
  // No page cap (PO 2026-12-14): read until there is no next page; stop only if a cursor repeats (an endless loop)
  const cursors = new Set<string>();
  for (let page = 0; ; page += 1) {
    if (page > 0) await http.sleep(registryPauseMs);
    const query = new URLSearchParams({ limit: "100", version: "latest", include_deleted: "true" });
    if (updatedSince) query.set("updated_since", updatedSince);
    if (cursor) query.set("cursor", cursor);
    const data = (await requestJson(http, `${registryApi}/servers?${query.toString()}`)) as RegistryListResponse;
    for (const entry of data.servers) {
      const server = toServer(entry);
      if (server) out.push(server);
    }
    cursor = data.metadata?.nextCursor ?? null;
    if (!cursor || data.servers.length === 0) return out;
    if (cursors.has(cursor)) throw new Error("Registry listing did not end: a cursor repeated");
    cursors.add(cursor);
  }
}

/** 一个服务的最新版本和首次发布时间（精选条目用）/ latest version and first publication of one server */
export async function registryServerFacts(http: Http, name: string): Promise<{ server: RegistryServer; first_published_at: string }> {
  const base = `${registryApi}/servers/${encodeURIComponent(name)}/versions`;
  const latest = toServer((await requestJson(http, `${base}/latest`)) as RegistryEntry);
  if (!latest) throw new Error(`registry entry without status: ${name}`);
  const versions = (await requestJson(http, base)) as { servers: RegistryEntry[] };
  const published = versions.servers
    .map((e) => e._meta[registryMetaKey]?.publishedAt)
    .filter((v): v is string => typeof v === "string")
    .sort();
  const first = published[0];
  if (!first) throw new Error(`registry entry without publishedAt: ${name}`);
  return { server: latest, first_published_at: first };
}

/** https://github.com/owner/repo(.git)(/…) → owner/repo；不是 GitHub 仓库就返回 null / parse a GitHub repo URL */
export function githubRepoOf(url: string | null): string | null {
  if (!url) return null;
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?(?:[/?#].*)?$/.exec(url.trim());
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return validRepo(repo) ? repo : null;
}
