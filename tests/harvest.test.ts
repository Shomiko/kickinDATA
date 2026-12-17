// Offline tests of one harvest with fake APIs: what is fetched, what is published, what is left out.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { runHarvest, withoutEmails } from "../src/harvest.ts";
import type { HarvestConfig } from "../src/harvest.ts";
import { fakeApi } from "./fixtures/fakeApi.ts";
import type { World } from "./fixtures/fakeApi.ts";

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (() => {
    throw new Error("real network request in a test");
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

const config: HarvestConfig = {
  topics: ["mcp-server", "agent-skills"],
  minStars: 500,
  curatedRepos: ["cur/tool"],
  curatedRegistryNames: ["io.github.cur/server"],
};

const readme = `# Public APIs\n\n## Index\n\n### Open Data\nAPI | Description | Auth | HTTPS | CORS\n|:---|:---|:---|:---|:---|\n| [Data One](https://data.example.org/) | Open numbers | \`apiKey\` | Yes | No |\n`;

function world(): World {
  return {
    repos: {
      "cur/tool": { stars: 50 },
      "cur/server": { stars: 40 },
      "acme/mcp-a": { stars: 900, topics: ["mcp-server"] },
      "acme/skills-b": { stars: 600, topics: ["agent-skills"] },
      "acme/low": { stars: 499, topics: ["agent-skills"] },
      "old/item": { stars: 120 },
      "reg/big": { stars: 700 },
      "reg/low": { stars: 100 },
    },
    registry: [
      { name: "io.github.cur/server", repo: "cur/server" },
      { name: "io.github.reg/big", repo: "reg/big", packages: [{ identifier: "x", env: "mail me at a.b@example.com" }] },
      { name: "io.github.reg/low", repo: "reg/low" },
      { name: "io.github.reg/gone", repo: "reg/gone" },
      { name: "com.gitlab/thing", repoUrl: "https://gitlab.com/x/y", repoSource: "gitlab" },
      { name: "io.github.old/deleted", repo: "old/deleted-repo", status: "deleted" },
    ],
    publicApisReadme: readme,
    apisGuru: {
      "example.com": {
        added: "2020-01-01T00:00:00Z",
        preferred: "1.0",
        versions: { "1.0": { updated: "2026-01-01T00:00:00Z", link: "https://api.apis.guru/x", swaggerUrl: "https://x/openapi.json", info: { title: "Example", description: "long text", contact: { url: "https://example.com", email: "a@example.com" }, "x-providerName": "example.com", "x-apisguru-categories": ["open_data"] } } },
      },
    },
  };
}

const run = (w: World, opts: { since?: string | null; knownRepos?: string[]; knownNames?: string[] } = {}) =>
  runHarvest({
    http: fakeApi(w).http,
    now: "2026-12-15T03:00:00.000Z",
    config,
    knownRepos: new Set(opts.knownRepos ?? ["old/item"]),
    knownRegistryNames: new Set(opts.knownNames ?? ["io.github.old/deleted"]),
    since: opts.since ?? null,
  });

test("full harvest: search hits, full facts for curated/known/hits/Registry repos over the threshold", async () => {
  const { harvest, knownRepos, knownRegistryNames } = await run(world());
  assert.equal(harvest.format, 2);
  assert.equal(harvest.mode, "full");
  assert.deepEqual(harvest.search_hits, [
    { topic: "mcp-server", repo: "acme/mcp-a" },
    { topic: "agent-skills", repo: "acme/skills-b" },
  ]);
  assert.deepEqual(Object.keys(harvest.repos).sort(), ["acme/mcp-a", "acme/skills-b", "cur/tool", "old/item", "reg/big"]);
  assert.equal(harvest.repos["old/item"]?.stars, 120, "known repos stay refreshed below the threshold");
  assert.ok(knownRepos.includes("reg/big"));
  assert.ok(knownRegistryNames.includes("io.github.reg/big"));
  assert.equal(harvest.curated_registry["io.github.cur/server"]?.first_published_at, "2026-01-01T00:00:00Z");
});

test("published Registry list: known names and repos with full facts only; e-mails replaced", async () => {
  const { harvest } = await run(world());
  assert.deepEqual(harvest.registry.map((s) => s.name), ["io.github.cur/server", "io.github.old/deleted", "io.github.reg/big"]);
  assert.equal(JSON.stringify(harvest).includes("a.b@example.com"), false);
  assert.match(JSON.stringify(harvest.registry.find((s) => s.name === "io.github.reg/big")?.packages), /\[email\]/);
});

test("API sources: parsed rows and the needed APIs.guru fields only (no descriptions, definitions or e-mails)", async () => {
  const { harvest } = await run(world());
  assert.deepEqual(harvest.apis?.public_apis, [
    { category: "Open Data", name: "Data One", url: "https://data.example.org/", description: "Open numbers", auth: "apiKey", https: "Yes", cors: "No" },
  ]);
  const text = JSON.stringify(harvest.apis?.apis_guru);
  for (const bad of ["long text", "swaggerUrl", "a@example.com"]) assert.equal(text.includes(bad), false, bad);
  assert.match(text, /"title":"Example"/);
});

test("an API source failure leaves the API part out but the harvest still succeeds", async () => {
  const w = world();
  delete w.publicApisReadme;
  const { harvest } = await run(w);
  assert.equal(harvest.apis, undefined);
  assert.ok(harvest.registry.length > 0);
});

test("incremental: the Registry is read for servers updated since the given time", async () => {
  const w = world();
  for (const s of w.registry) s.updatedAt = "2026-06-01T00:00:00Z";
  const big = w.registry.find((s) => s.name === "io.github.reg/big");
  if (big) big.updatedAt = "2026-12-14T00:00:00Z";
  const { harvest } = await run(w, { since: "2026-12-13T03:00:00.000Z" });
  assert.equal(harvest.mode, "incremental");
  assert.deepEqual(harvest.registry.map((s) => s.name), ["io.github.reg/big"]);
});

// The code does read one file: the public-apis README, through the GitHub contents API (src/apis.ts). This test checks
// the source text: no raw.githubusercontent.com address and no other /contents/ path. The next test checks the requests.
test("source text: no raw-file host, and the only /contents/ path is the public-apis README", async () => {
  for (const dir of ["src", "scripts"]) {
    for (const f of await readdir(dir)) {
      const text = await readFile(`${dir}/${f}`, "utf8");
      assert.equal(/raw\.githubusercontent\.com|\/contents\/(?!README\.md`)/.test(text), false, `${dir}/${f}`);
    }
  }
});

test("requests: one file is read (the public-apis README); its table rows are published, its text is not", async () => {
  const w = world();
  w.publicApisReadme = `${readme}\n## Notes\n\nfree text outside the tables\n`;
  const api = fakeApi(w);
  const { harvest } = await runHarvest({ http: api.http, now: "2026-12-15T03:00:00.000Z", config, knownRepos: new Set(["old/item"]), knownRegistryNames: new Set(["io.github.old/deleted"]), since: null });
  const paths = api.calls.map((c) => {
    const u = new URL(c);
    return `${u.origin}${u.pathname}`;
  });
  const fileReads = paths.filter((p) => p.includes("/contents/") || p.includes("raw.githubusercontent.com"));
  assert.deepEqual(fileReads, ["https://api.github.com/repos/public-apis/public-apis/contents/README.md"]);
  const allowed = [
    /^https:\/\/api\.github\.com\/search\/repositories$/,
    /^https:\/\/api\.github\.com\/graphql$/,
    /^https:\/\/api\.github\.com\/repos\/public-apis\/public-apis\/contents\/README\.md$/,
    /^https:\/\/registry\.modelcontextprotocol\.io\/v0\.1\/servers(\/[^/]+\/versions(\/latest)?)?$/,
    /^https:\/\/api\.apis\.guru\/v2\/list\.json$/,
  ];
  for (const p of paths) assert.ok(allowed.some((re) => re.test(p)), p);
  assert.deepEqual(harvest.apis?.public_apis.map((r) => Object.keys(r).sort()), [["auth", "category", "cors", "description", "https", "name", "url"]]);
  const text = JSON.stringify(harvest);
  for (const absent of ["# Public APIs", "## Index", "free text outside the tables"]) assert.equal(text.includes(absent), false, absent);
});

test("withoutEmails is idempotent", () => {
  const once = withoutEmails({ a: ["x@y.io", { b: "c@d.org" }] });
  assert.deepEqual(withoutEmails(once), once);
});

test("new-only run: facts fetched only for repos missing from the previous harvest; the rest carried over", async () => {
  const w = world();
  const first = await run(w);
  const before = first.harvest.repos["acme/mcp-a"];
  const mcp = w.repos["acme/mcp-a"];
  if (mcp) mcp.stars = 5000;
  w.repos["acme/fresh"] = { stars: 600, topics: ["mcp-server"] };
  const api = fakeApi(w);
  const second = await runHarvest({
    http: api.http,
    now: "2026-12-15T09:00:00.000Z",
    config,
    knownRepos: new Set(first.knownRepos),
    knownRegistryNames: new Set(first.knownRegistryNames),
    since: "2026-12-13T03:00:00.000Z",
    refresh: "new",
    prevRepos: first.harvest.repos,
    prevRegistry: first.registryAll,
  });
  assert.equal(second.harvest.refresh, "new");
  assert.deepEqual(second.harvest.repos["acme/mcp-a"], before, "carried over, not refetched");
  assert.equal(second.harvest.repos["acme/fresh"]?.stars, 600, "new repo fetched");
  assert.ok(second.knownRepos.includes("acme/fresh"));
});

test("the full Registry list: a full read replaces it, an incremental read updates servers by name", async () => {
  const w = world();
  const first = await run(w);
  assert.equal(first.registryAll.length, w.registry.length, "every server, whatever its stars");
  for (const s of w.registry) s.updatedAt = "2026-06-01T00:00:00Z";
  const low = w.registry.find((s) => s.name === "io.github.reg/low");
  if (low) {
    low.version = "9.9.9";
    low.updatedAt = "2026-12-14T00:00:00Z";
  }
  const second = await runHarvest({
    http: fakeApi(w).http,
    now: "2026-12-15T00:00:00.000Z",
    config,
    knownRepos: new Set(first.knownRepos),
    knownRegistryNames: new Set(first.knownRegistryNames),
    since: "2026-12-13T00:00:00.000Z",
    prevRepos: first.harvest.repos,
    prevRegistry: first.registryAll,
  });
  assert.equal(second.registryAll.length, first.registryAll.length);
  assert.equal(second.registryAll.find((s) => s.name === "io.github.reg/low")?.version, "9.9.9");
  assert.equal(JSON.stringify(second.registryAll).includes("a.b@example.com"), false);
});

test("O2: accepted submissions are in the harvest and their repos have full facts, whatever their stars", async () => {
  const w = world();
  w.repos["tiny/tool"] = { stars: 3, description: "Write to me: me@example.com" };
  const { harvest } = await runHarvest({
    http: fakeApi(w).http,
    now: "2026-12-15T03:00:00.000Z",
    config,
    knownRepos: new Set(),
    knownRegistryNames: new Set(),
    since: null,
    submissions: [{ repo: "tiny/tool", type: "skill", issue: 4, by_owner: true, submitted_at: "2026-12-15T01:00:00.000Z" }],
  });
  assert.deepEqual(harvest.submissions.map((s) => [s.repo, s.issue]), [["tiny/tool", 4]]);
  assert.equal(harvest.repos["tiny/tool"]?.stars, 3);
  assert.equal(harvest.repos["tiny/tool"]?.description, "Write to me: [email]");
});
