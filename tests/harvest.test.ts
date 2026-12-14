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
  assert.equal(harvest.format, 1);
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

test("no file contents: the code reads only official API endpoints, never raw files", async () => {
  for (const dir of ["src", "scripts"]) {
    for (const f of await readdir(dir)) {
      const text = await readFile(`${dir}/${f}`, "utf8");
      assert.equal(/raw\.githubusercontent\.com|\/contents\/(?!README\.md`)/.test(text), false, `${dir}/${f}`);
    }
  }
});

test("withoutEmails is idempotent", () => {
  const once = withoutEmails({ a: ["x@y.io", { b: "c@d.org" }] });
  assert.deepEqual(withoutEmails(once), once);
});
