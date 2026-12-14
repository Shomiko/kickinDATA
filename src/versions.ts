// GitHub Release → 最新正式版 + 更晚的预发布版（和 Shomiko/Kick-inPon 的 src/import/versions.ts 相同）。
// GitHub releases → the latest stable plus a newer pre-release (same as src/import/versions.ts in Kick-inPon).
export type VersionChannel = "stable" | "prerelease";

/** 每个仓库取最近几个 Release / how many recent releases each repo query reads */
export const releasesPerRepo = 10;

/** GraphQL 查询里多取的 Release 字段（同一次批量查询，不另发请求）/ the release fields added to the batched query */
export const releaseFields = `releases(first: ${releasesPerRepo}, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { tagName isPrerelease isDraft publishedAt url } }`;

/** GraphQL 返回的一个 Release / one release from GraphQL */
export interface ReleaseNode {
  tagName: string;
  isPrerelease: boolean;
  isDraft: boolean;
  publishedAt: string | null;
  url: string;
}

/** 这次运行看到的一个版本（还没有收录日期）/ a version seen in this run, before dates are assigned */
export interface FoundVersion {
  channel: VersionChannel;
  version: string;
  url: string | null;
}

const maxVersionChars = 200;

function cleanVersion(text: string | null | undefined): string | null {
  const v = (text ?? "").trim();
  return v === "" || [...v].length > maxVersionChars ? null : v;
}

const httpsUrl = (url: string): string | null => (/^https:\/\//.test(url) ? url : null);

/**
 * GitHub：从最近的 Release 里挑最新正式版，和比它更晚发布的最新预发布版（没有正式版时只有预发布版）。草稿、没有发布时间的不算。
 * GitHub: the latest stable release, plus the latest pre-release published after it (or alone when there is no stable
 * one). Drafts and releases without a publish time never count.
 */
export function pickReleases(nodes: readonly ReleaseNode[] | null | undefined): FoundVersion[] {
  const published = (nodes ?? [])
    .filter((n) => !n.isDraft && n.publishedAt !== null && cleanVersion(n.tagName) !== null)
    .sort((a, b) => (a.publishedAt === b.publishedAt ? (a.tagName < b.tagName ? 1 : -1) : (a.publishedAt as string) < (b.publishedAt as string) ? 1 : -1));
  const stable = published.find((n) => !n.isPrerelease);
  const pre = published.find((n) => n.isPrerelease);
  const out: FoundVersion[] = [];
  if (stable) out.push({ channel: "stable", version: cleanVersion(stable.tagName) as string, url: httpsUrl(stable.url) });
  if (pre && (!stable || (pre.publishedAt as string) > (stable.publishedAt as string))) {
    out.push({ channel: "prerelease", version: cleanVersion(pre.tagName) as string, url: httpsUrl(pre.url) });
  }
  return out;
}
