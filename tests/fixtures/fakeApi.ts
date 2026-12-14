// A fake GitHub API, Official MCP Registry API, public-apis README and APIs.guru list (offline). Adapted from
// Kickinpon's tests/fixtures/importWorld.ts.
import type { FetchFn, Http } from "../../src/http.ts";
import type { ReleaseNode } from "../../src/versions.ts";

const registryMetaKey = "io.modelcontextprotocol.registry/official";

export interface FakeRepo {
  stars: number;
  topics?: string[];
  archived?: boolean;
  fork?: boolean;
  description?: string | null;
  license?: string | null;
  /** 改名：旧名字仍能查到，返回新名字 / renamed: the old name still resolves to this one */
  formerly?: string;
  /** INC-09：最近的 Release（GraphQL 的 releases.nodes）/ recent releases */
  releases?: ReleaseNode[];
}

export interface FakeServer {
  name: string;
  version?: string;
  description?: string;
  status?: string;
  isLatest?: boolean;
  repo?: string | null;
  repoUrl?: string;
  repoSource?: string;
  /** INC-10：Registry 自己给的安装信息原文 / the Registry's own install info, verbatim */
  packages?: unknown[];
  remotes?: unknown[];
  /** Registry 的 updatedAt（默认 2026-06-01）/ the Registry's updatedAt (default 2026-06-01) */
  updatedAt?: string;
}

export interface World {
  repos: Record<string, FakeRepo>;
  registry: FakeServer[];
  /** 搜索接口被调用的次数 / how many search requests were made */
  searchQueries?: number;
  /** public-apis README text; undefined = the request fails */
  publicApisReadme?: string;
  apisGuru?: unknown;
}


function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function find(world: World, name: string): [string, FakeRepo] | undefined {
  const lower = name.toLowerCase();
  return Object.entries(world.repos).find(([k, v]) => k.toLowerCase() === lower || v.formerly?.toLowerCase() === lower);
}

function serverJson(s: FakeServer): unknown {
  const url = s.repoUrl ?? (s.repo ? `https://github.com/${s.repo}` : undefined);
  return {
    server: {
      name: s.name,
      version: s.version ?? "1.0.0",
      description: s.description ?? `server ${s.name}`,
      ...(url ? { repository: { url, source: s.repoSource ?? "github" } } : {}),
      ...(s.packages ? { packages: s.packages } : {}),
      ...(s.remotes ? { remotes: s.remotes } : {}),
    },
    _meta: {
      [registryMetaKey]: {
        status: s.status ?? "active",
        isLatest: s.isLatest ?? true,
        publishedAt: "2026-01-01T00:00:00Z",
        updatedAt: s.updatedAt ?? "2026-06-01T00:00:00Z",
      },
    },
  };
}

export interface FakeApi {
  http: Http;
  calls: string[];
}

/** 假接口：只认导入脚本会用的几个地址，其余一律报错 / the fake API answers only the endpoints the import uses */
export function fakeApi(world: World): FakeApi {
  const calls: string[] = [];
  const fetch: FetchFn = async (url, init) => {
    calls.push(url);
    const u = new URL(url);
    if (u.origin === "https://api.github.com" && u.pathname === "/search/repositories") {
      const q = u.searchParams.get("q") ?? "";
      const topic = /topic:(\S+)/.exec(q)?.[1] ?? "";
      const range = /stars:(>=|>)?(\d+)(?:\.\.(\d+|\*))?/.exec(q);
      const lo = Number(range?.[2] ?? "0") + (range?.[1] === ">" ? 1 : 0);
      const hi = range?.[3] !== undefined && range[3] !== "*" ? Number(range[3]) : Number.POSITIVE_INFINITY;
      const page = Number(u.searchParams.get("page") ?? "1");
      const per = Number(u.searchParams.get("per_page") ?? "30");
      world.searchQueries = (world.searchQueries ?? 0) + 1;
      const hits = Object.entries(world.repos)
        // 搜索默认不含复刻 / search leaves forks out by default
        .filter(([, r]) => (r.topics ?? []).includes(topic) && r.stars >= lo && r.stars <= hi && !r.fork)
        .sort(([a, x], [b, y]) => y.stars - x.stars || (a < b ? -1 : 1));
      // 和真实接口一样：total_count 是全部数量，但最多只给 1000 条 / like the real API: full total, at most 1000 items
      const given = hits.slice(0, 1000);
      return json({
        total_count: hits.length,
        items: given.slice((page - 1) * per, page * per).map(([k, r]) => ({ full_name: k, stargazers_count: r.stars })),
      });
    }
    if (u.origin === "https://api.github.com" && u.pathname === "/graphql" && init?.method === "POST") {
      const query = (JSON.parse(String(init.body)) as { query: string }).query;
      const data: Record<string, unknown> = { rateLimit: { remaining: 4999, resetAt: "2026-12-07T13:00:00Z" } };
      const errors: unknown[] = [];
      for (const m of query.matchAll(/(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)) {
        const alias = m[1] as string;
        const hit = find(world, `${m[2]}/${m[3]}`);
        if (!hit) {
          data[alias] = null;
          errors.push({ type: "NOT_FOUND", path: [alias], message: "Could not resolve to a Repository" });
          continue;
        }
        const [name, r] = hit;
        data[alias] = {
          nameWithOwner: name,
          url: `https://github.com/${name}`,
          description: r.description === undefined ? `about ${name}` : r.description,
          stargazerCount: r.stars,
          forkCount: 3,
          isArchived: r.archived ?? false,
          isFork: r.fork ?? false,
          pushedAt: "2026-11-30T00:00:00Z",
          createdAt: "2025-01-01T00:00:00Z",
          licenseInfo: r.license === null ? null : { spdxId: r.license ?? "Apache-2.0" },
          watchers: { totalCount: 7 },
          issues: { totalCount: 2 },
          pullRequests: { totalCount: 1 },
          // INC-25：查询里写了 repositoryTopics 才返回 / only when the query asks for topics
          ...(/repositoryTopics\(first:/.test(query) ? { repositoryTopics: { nodes: (r.topics ?? []).map((name) => ({ topic: { name } })) } } : {}),
          // 查询里写了 releases 才返回 / only when the query asks for releases
          ...(/releases\(first: 10/.test(query) ? { releases: { nodes: r.releases ?? [] } } : {}),
        };
      }
      return json({ data, ...(errors.length > 0 ? { errors } : {}) });
    }
    if (u.origin === "https://registry.modelcontextprotocol.io" && u.pathname === "/v0.1/servers") {
      const limit = Number(u.searchParams.get("limit") ?? "30");
      const start = Number(u.searchParams.get("cursor") ?? "0");
      const since = u.searchParams.get("updated_since");
      const all = world.registry
        .filter((s) => u.searchParams.get("include_deleted") === "true" || s.status !== "deleted")
        .filter((s) => since === null || (s.updatedAt ?? "2026-06-01T00:00:00Z") > since);
      const page = all.slice(start, start + limit);
      const next = start + limit < all.length ? String(start + limit) : null;
      return json({ servers: page.map(serverJson), metadata: { count: page.length, ...(next ? { nextCursor: next } : {}) } });
    }
    const versions = /^\/v0\.1\/servers\/([^/]+)\/versions(\/latest)?$/.exec(u.pathname);
    if (u.origin === "https://registry.modelcontextprotocol.io" && versions) {
      const s = world.registry.find((x) => x.name === decodeURIComponent(versions[1] as string));
      if (!s) return json({ error: "not found" }, 404);
      return json(versions[2] ? serverJson(s) : { servers: [serverJson(s)] });
    }
    if (u.origin === "https://api.github.com" && u.pathname === "/repos/public-apis/public-apis/contents/README.md") {
      if (world.publicApisReadme === undefined) return json({ message: "boom" }, 500);
      return json({ encoding: "base64", content: Buffer.from(world.publicApisReadme).toString("base64") });
    }
    if (url === "https://api.apis.guru/v2/list.json") return json(world.apisGuru ?? {});
    throw new Error(`unexpected request: ${init?.method ?? "GET"} ${url}`);
  };
  return { http: { fetch, token: "test-token", sleep: async () => undefined, retries: 0 }, calls };
}

