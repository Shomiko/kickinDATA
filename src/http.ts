// Network calls for the harvest: the official GitHub API (REST search, GraphQL, and one REST contents request), the
// Official MCP Registry API and the APIs.guru list.
// fetch is injected, so tests use a fake one and never touch the network. Retries with backoff; persistent failure throws.
// One file is read: the README of public-apis/public-apis, through the GitHub contents API (src/apis.ts); only the
// rows of its category tables are published, not the README text. No other file contents (READMEs, SKILL.md and so
// on) are requested; everything else is metadata.

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface Http {
  fetch: FetchFn;
  /** GitHub 令牌（Actions 的 GITHUB_TOKEN）/ GitHub token */
  token?: string;
  sleep: (ms: number) => Promise<void>;
  /** 每次请求最多重试几次 / retries per request */
  retries?: number;
}

export const githubApi = "https://api.github.com";
export const registryApi = "https://registry.modelcontextprotocol.io/v0.1";
const userAgent = "kickinDATA-harvest (+https://github.com/Shomiko/kickinDATA)";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, url: string) {
    super(`${status}: ${url}`);
    this.status = status;
  }
}

function retryable(response: Response): boolean {
  if (response.status === 429 || response.status >= 500) return true;
  // GitHub 的次级限流用 403 + retry-after 或 remaining=0 表示 / GitHub secondary rate limits use 403
  return response.status === 403 && (response.headers.get("retry-after") !== null || response.headers.get("x-ratelimit-remaining") === "0");
}

/** 请求 JSON；429、5xx、限流 403 和网络错误按 2、4、8、16 秒退避重试 / GET or POST JSON with backoff */
export async function requestJson(http: Http, url: string, init: RequestInit = {}): Promise<unknown> {
  const retries = http.retries ?? 4;
  const headers: Record<string, string> = { "user-agent": userAgent, accept: "application/json", ...(init.headers as Record<string, string> | undefined) };
  if (http.token && url.startsWith(githubApi)) headers.authorization = `Bearer ${http.token}`;
  let lastError: Error = new Error(`no attempt: ${url}`);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) await http.sleep(1000 * 2 ** attempt);
    let response: Response;
    try {
      response = await http.fetch(url, { ...init, headers });
    } catch (error) {
      lastError = error as Error;
      continue;
    }
    if (response.ok) {
      // 偶尔返回 200 但正文被截断（GitHub GraphQL 超时）：按可重试的错误处理 / a truncated 200 body is retried
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        lastError = new Error(`invalid JSON (${text.length} bytes): ${url}`);
        continue;
      }
    }
    lastError = new HttpError(response.status, url);
    if (!retryable(response)) break;
  }
  throw lastError;
}
