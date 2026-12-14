// Run one harvest and write data/harvest.json, data/known-repos.txt, data/known-registry-names.txt.
// Full on Mondays (UTC), when there is no previous harvest, or with --full; otherwise incremental (Registry servers
// updated since two days before the previous harvest; the overlap covers a missed day).
//
// usage: GITHUB_TOKEN=... node scripts/harvest.ts [--full]
// Prints counts only (never item lists), so the public Actions log stays short.
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { runHarvest } from "../src/harvest.ts";
import type { Harvest, HarvestConfig } from "../src/harvest.ts";

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN is not set");
  process.exit(1);
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
const lines = (text: string | null): string[] =>
  (text ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));

const topics = JSON.parse((await readText("config/topics.json")) ?? "{}") as { min_stars: number; topics: string[] };
const curated = JSON.parse((await readText("config/curated.json")) ?? "{}") as { repos: string[]; registry_names: string[] };
const config: HarvestConfig = { topics: topics.topics, minStars: topics.min_stars, curatedRepos: curated.repos, curatedRegistryNames: curated.registry_names };

const prevText = await readText("data/harvest.json");
const prev = prevText ? (JSON.parse(prevText) as Harvest) : null;
const now = new Date();
const full = process.argv.includes("--full") || prev === null || now.getUTCDay() === 1;
const since = full ? null : new Date(Date.parse((prev as Harvest).fetched_at) - 2 * 24 * 3600 * 1000).toISOString();

const out = await runHarvest({
  http: { fetch: (url, init) => fetch(url, init), token, sleep: (ms) => sleep(ms).then(() => undefined) },
  now: now.toISOString(),
  config,
  knownRepos: new Set(lines(await readText("data/known-repos.txt")).map((r) => r.toLowerCase())),
  knownRegistryNames: new Set(lines(await readText("data/known-registry-names.txt"))),
  since,
  log: (line) => console.log(line),
});

const header = (what: string): string =>
  `# ${what}: everything any harvest has published (kept so items stay refreshed). One per line; add by hand if needed.\n`;
await writeFile("data/harvest.json", `${JSON.stringify(out.harvest, null, 1)}\n`);
await writeFile("data/known-repos.txt", header("GitHub repos (lower-case owner/repo)") + out.knownRepos.join("\n") + "\n");
await writeFile("data/known-registry-names.txt", header("Official MCP Registry server names") + out.knownRegistryNames.join("\n") + "\n");
console.log(`mode: ${out.harvest.mode}; search hits ${out.harvest.search_hits.length}; repos ${Object.keys(out.harvest.repos).length}; Registry ${out.harvest.registry.length}`);
