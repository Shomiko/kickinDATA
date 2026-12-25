// Offline tests of the price tables (Kick-inPon INC-41, checks Q1–Q4). Nothing here touches the network: the
// conversion runs on the sample tables in tests/fixtures/prices/, and the script runs against a git repository made
// in a temporary folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { buildPriceFile, fromLitellm, fromModelsDev } from "../src/prices.ts";
import type { PriceFile, PriceSource, TomlFile } from "../src/prices.ts";

const root = resolve(".");
const fixtures = join(root, "tests/fixtures/prices");
const config = JSON.parse(await readFile(join(root, "config/price-sources.json"), "utf8")) as { sources: PriceSource[] };
const litellm = config.sources.find((s) => s.name === "litellm")!;
const modelsDev = config.sources.find((s) => s.name === "models.dev")!;
const stampA = { commit: "a".repeat(40), fetched_at: "2026-12-18T00:00:00Z" };
const stampB = { commit: "b".repeat(40), fetched_at: "2026-12-18T00:00:00Z" };

async function tomlTree(dir: string, rel = ""): Promise<TomlFile[]> {
  const out: TomlFile[] = [];
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await tomlTree(dir, path)));
    else if (entry.name.endsWith(".toml")) out.push({ path, data: parseToml(await readFile(join(dir, path), "utf8")) });
  }
  return out;
}

const litellmTable = JSON.parse(await readFile(join(fixtures, "litellm.json"), "utf8")) as Record<string, Record<string, unknown>>;
const fromA = fromLitellm(litellmTable, litellm, stampA);
const fromB = fromModelsDev(await tomlTree(join(fixtures, "models-dev/providers")), modelsDev, stampB);
const built = buildPriceFile(
  [
    { source: litellm, stamp: stampA, converted: fromA },
    { source: modelsDev, stamp: stampB, converted: fromB },
  ],
  null,
);

test("Q1: the sample tables convert to the fixed result, and every record carries its source, prices, link, commit and read time", async () => {
  const expected = JSON.parse(await readFile(join(fixtures, "expected.json"), "utf8")) as PriceFile;
  assert.deepEqual(JSON.parse(JSON.stringify(built)), expected);
  assert.ok(built.records.length > 0);
  for (const record of built.records) {
    assert.ok(["litellm", "models.dev"].includes(record.source));
    assert.ok(record.key !== "" && record.model !== "" && record.vendor !== "");
    assert.match(record.commit, /^[0-9a-f]{40}$/);
    assert.match(record.fetched_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.ok(record.url.startsWith("https://github.com/") && record.url.includes(record.commit));
    assert.ok(record.prices.length > 0);
    for (const price of record.prices) {
      assert.equal(typeof price.amount, "number");
      assert.equal(price.currency, "USD");
      assert.ok(price.unit !== "" && price.item !== "");
    }
  }
  // a file named "name@default.toml" must not read as an e-mail address to the data check (O3)
  assert.doesNotMatch(JSON.stringify(built), /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.ok(built.records.some((r) => r.key === "acme/models/acme-draft@default" && r.url.endsWith("/acme-draft%40default.toml")));
  // units as the sources state them
  const large = built.records.find((r) => r.key === "acme/models/acme-large")!;
  assert.deepEqual(large.prices.find((p) => p.item === "text.input" && p.when === undefined), { item: "text.input", amount: 3.5, currency: "USD", unit: "1M tokens" });
  assert.deepEqual(large.prices.find((p) => p.item === "web_search"), { item: "web_search", amount: 10, currency: "USD", unit: "1K searches" });
  assert.equal(JSON.stringify(large.prices.find((p) => p.item === "text.input" && p.when !== undefined)?.when), JSON.stringify({ context: { gt: 200000 } }));
  assert.equal(built.records.find((r) => r.key === "acme/models/vision/acme-video")!.prices[0].unit, "second");
  // the model's own name is copied where the entry has one, and left out where it has none
  assert.equal(built.records.find((r) => r.key === "budget/models/open-small")!.base_model, "acme/acme-small-2");
  assert.deepEqual(built.records.filter((r) => "base_model" in r).map((r) => r.key), ["budget/models/open-small"]);
  const litellmLarge = built.records.find((r) => r.source === "litellm" && r.key === "acme-large")!;
  assert.equal(litellmLarge.prices.find((p) => p.item === "cache_read_input_token_cost")!.unit, "token");
  assert.equal(litellmLarge.prices.find((p) => p.item === "search_context_cost_per_query.search_context_size_high")!.amount, 0.02);
});

test("Q2: nothing is filtered: priced entries in = records out, unpriced entries are counted, and two prices for one model both stay", () => {
  // counted straight from the sample files, not through the converter
  const hasCost = (value: unknown): boolean =>
    typeof value === "object" && value !== null && Object.entries(value).some(([k, v]) => (/cost|price/i.test(k) && typeof v !== "string") || hasCost(v));
  const keys = Object.keys(litellmTable).filter((k) => k !== "sample_spec");
  const priced = keys.filter((k) => hasCost(litellmTable[k]));
  assert.equal(fromA.records.length, priced.length);
  assert.deepEqual(fromA.records.map((r) => r.key).sort(), priced.sort());
  assert.deepEqual(fromA.stats, { entries: keys.length + 1, priced: priced.length, no_price: keys.length - priced.length, not_a_model: 1 });
  assert.equal(fromA.stats.no_price, 2);
  // a free model (price 0) is a priced entry
  assert.ok(fromA.records.some((r) => r.key === "acme-free" && r.prices.every((p) => p.amount === 0)));
  assert.deepEqual(fromB.stats, { entries: 5, priced: 4, no_price: 1, not_a_model: 0 });
  assert.equal(fromB.records.length, 4);
  assert.equal(built.records.length, fromA.records.length + fromB.records.length);
  assert.deepEqual(built.sources.map((s) => s.stats), [fromA.stats, fromB.stats]);
  // the same model, priced differently by the two tables: both records are there, each with its own link
  const a = built.records.find((r) => r.source === "litellm" && r.model === "acme-large")!;
  const b = built.records.find((r) => r.source === "models.dev" && r.model === "acme-large")!;
  assert.equal(a.prices.find((p) => p.item === "input_cost_per_token")!.amount * 1e6, 3);
  assert.equal(b.prices.find((p) => p.item === "text.input" && p.when === undefined)!.amount, 3.5);
  assert.notEqual(a.url, b.url);
  // a reseller's price for the same model is its own record too
  assert.ok(built.records.some((r) => r.key === "budget/acme-large" && r.vendor === "budget"));
});

test("Q3: the script contacts only the addresses in config/price-sources.json; every source has a licence, its link and a check date", async () => {
  const allowedHosts = new Set(["github.com", "raw.githubusercontent.com"]);
  assert.equal(config.sources.length, 2);
  for (const source of config.sources) {
    assert.ok(source.license !== "" && source.license_checked_on !== "");
    assert.match(source.license_checked_on, /^\d{4}-\d\d-\d\d$/);
    for (const url of [source.git_url, source.raw_url, source.blob_url, source.license_url]) {
      if (url === undefined) continue;
      assert.ok(allowedHosts.has(new URL(url.replace(/\{\w+\}/g, "x")).hostname), url);
    }
    assert.ok(new URL(source.license_url).pathname.startsWith(`/${source.repo}/`));
    assert.ok(source.git_url.includes(source.repo) && source.blob_url.includes(source.repo));
  }
  const configText = await readFile(join(root, "config/price-sources.json"), "utf8");
  const code = (await readFile(join(root, "scripts/prices.ts"), "utf8")) + (await readFile(join(root, "src/prices.ts"), "utf8"));
  // no address is written in the code: every address comes from the config file
  assert.doesNotMatch(code, /https?:\/\//);
  assert.doesNotMatch(code, /from "\.\.\/src\/(http|sources|apis|harvest|submission)\.ts"/);
  for (const text of [configText, code]) {
    assert.doesNotMatch(text, /openrouter/i);
    for (const vendorSite of ["openai.com", "anthropic.com", "claude.com", "cursor.com", "google.com", "x.ai", "mistral.ai", "deepseek.com"]) {
      assert.ok(!text.includes(vendorSite), vendorSite);
    }
  }
  const urls = configText.match(/https?:\/\/[^"\s]+/g) ?? [];
  assert.ok(urls.length > 0);
  for (const url of urls) assert.ok(allowedHosts.has(new URL(url.replace(/\{\w+\}/g, "x")).hostname), url);
});

const git = (cwd: string, ...args: string[]): void => {
  const done = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
};
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test("Q4: the harvest schedule is unchanged, and a failed price step leaves the previous price file as it is", async () => {
  const workflow = await readFile(join(root, ".github/workflows/harvest.yml"), "utf8");
  assert.deepEqual(workflow.match(/cron:.*/g), ['cron: "0 0,6,12,18 * * *" # every 6 hours (UTC)']);
  assert.match(workflow, /node scripts\/prices\.ts/);
  const others = (await readdir(join(root, ".github/workflows"))).filter((f) => f !== "harvest.yml");
  // No other workflow harvests prices or runs on a schedule. One exception to the schedule part: sync-from-site.yml
  // (Kick-inPon INC-52), which copies the README lines about Kickinpon from the site and touches README.md only.
  for (const file of others) {
    const text = await readFile(join(root, ".github/workflows", file), "utf8");
    assert.doesNotMatch(text, file === "sync-from-site.yml" ? /prices/ : /prices|schedule:/, file);
  }
  const sync = await readFile(join(root, ".github/workflows/sync-from-site.yml"), "utf8");
  assert.match(sync, /readmes: "README\.md"\n/);
  assert.doesNotMatch(sync, /secrets\.|run:/);

  const tmp = await mkdtemp(join(tmpdir(), "prices-test-"));
  try {
    // a local git repository stands in for the source
    const repo = join(tmp, "source");
    await cp(join(fixtures, "models-dev"), repo, { recursive: true });
    git(repo, "init", "--quiet", "--initial-branch", "dev");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "sample");
    const source = { ...modelsDev, git_url: repo };
    const good = join(tmp, "good.json");
    await writeFile(good, JSON.stringify({ sources: [source] }));
    const out = join(tmp, "out/api-prices.json");
    const first = spawnSync(process.execPath, [join(root, "scripts/prices.ts"), "--out", out], { cwd: root, env: childEnv({ PRICE_SOURCES: good }), encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    const written = await readFile(out, "utf8");
    const file = JSON.parse(written) as PriceFile;
    assert.equal(file.format, "kickindata-prices/1");
    assert.equal(file.records.length, 4);
    assert.match(file.records[0].commit, /^[0-9a-f]{40}$/);

    // same source again: nothing changed, so the file is byte for byte the same (no new read time)
    const again = spawnSync(process.execPath, [join(root, "scripts/prices.ts"), "--out", out], { cwd: root, env: childEnv({ PRICE_SOURCES: good }), encoding: "utf8" });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(await readFile(out, "utf8"), written);

    // the source cannot be read: the script fails and the previous file stays
    const bad = join(tmp, "bad.json");
    await writeFile(bad, JSON.stringify({ sources: [{ ...source, git_url: join(tmp, "missing") }] }));
    const failed = spawnSync(process.execPath, [join(root, "scripts/prices.ts"), "--out", out], { cwd: root, env: childEnv({ PRICE_SOURCES: bad }), encoding: "utf8" });
    assert.notEqual(failed.status, 0);
    assert.equal(await readFile(out, "utf8"), written);

    // the source has no priced entry at all (a broken table): the script fails and the previous file stays
    const empty = join(tmp, "empty");
    await cp(join(fixtures, "models-dev"), empty, { recursive: true });
    await rm(join(empty, "providers/budget"), { recursive: true });
    await rm(join(empty, "providers/acme/models/acme-large.toml"));
    await rm(join(empty, "providers/acme/models/acme-draft@default.toml"));
    await rm(join(empty, "providers/acme/models/vision"), { recursive: true });
    git(empty, "init", "--quiet", "--initial-branch", "dev");
    git(empty, "add", ".");
    git(empty, "commit", "--quiet", "-m", "sample");
    const emptyConfig = join(tmp, "empty.json");
    await writeFile(emptyConfig, JSON.stringify({ sources: [{ ...source, git_url: empty }] }));
    const noPrices = spawnSync(process.execPath, [join(root, "scripts/prices.ts"), "--out", out], { cwd: root, env: childEnv({ PRICE_SOURCES: emptyConfig }), encoding: "utf8" });
    assert.notEqual(noPrices.status, 0);
    assert.equal(await readFile(out, "utf8"), written);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  // in the workflow the price step runs after the harvest, and its failure does not stop the harvest commit
  const step = workflow.slice(workflow.indexOf("- name: prices"));
  assert.ok(workflow.indexOf("- name: prices") > workflow.indexOf("- name: harvest"));
  assert.ok(workflow.indexOf("- name: prices") < workflow.indexOf("- name: commit"));
  assert.match(step.slice(0, step.indexOf("- name:", 10)), /continue-on-error: true/);
});
