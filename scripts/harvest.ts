// Run one harvest and write data/harvest.json, data/registry/*.json, data/known-repos.txt, data/known-registry-names.txt.
//
// Schedule (UTC): every 6 hours. The 00:00 run on Mondays is full (whole Registry, every repo's facts refreshed); every
// other run is new-only: topics searched in full, Registry servers updated since two days before the previous harvest,
// facts fetched only for repos that are new (the rest are carried over until the next full run).
// Flags override: --full, --refresh, --new. Without a previous harvest the run is always full.
//
// usage: GITHUB_TOKEN=... node scripts/harvest.ts [--full|--refresh|--new]
// Prints counts only (never item lists), so the public Actions log stays short.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { runHarvest } from "../src/harvest.ts";
import type { Harvest, HarvestConfig } from "../src/harvest.ts";
import type { RegistryServer } from "../src/sources.ts";
import type { Submission } from "../src/submission.ts";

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

const registryDir = "data/registry";
/** Servers per Registry file: keeps each file far below GitHub's 100 MB limit */
const registryShard = 5000;

async function readRegistry(): Promise<RegistryServer[]> {
  const files = (await readdir(registryDir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort();
  const out: RegistryServer[] = [];
  for (const f of files) out.push(...(JSON.parse(await readFile(`${registryDir}/${f}`, "utf8")) as RegistryServer[]));
  return out;
}

async function writeRegistry(all: readonly RegistryServer[]): Promise<number> {
  await mkdir(registryDir, { recursive: true });
  const names: string[] = [];
  for (let i = 0; i * registryShard < all.length; i += 1) {
    const name = `registry-${String(i + 1).padStart(3, "0")}.json`;
    names.push(name);
    await writeFile(`${registryDir}/${name}`, `${JSON.stringify(all.slice(i * registryShard, (i + 1) * registryShard), null, 1)}\n`);
  }
  for (const f of await readdir(registryDir)) if (f.endsWith(".json") && !names.includes(f)) await rm(`${registryDir}/${f}`);
  return names.length;
}

const topics = JSON.parse((await readText("config/topics.json")) ?? "{}") as { min_stars: number; topics: string[] };
const curated = JSON.parse((await readText("config/curated.json")) ?? "{}") as { repos: string[]; registry_names: string[] };
const config: HarvestConfig = { topics: topics.topics, minStars: topics.min_stars, curatedRepos: curated.repos, curatedRegistryNames: curated.registry_names };

const prevText = await readText("data/harvest.json");
const prev = prevText ? (JSON.parse(prevText) as Harvest) : null;
const prevRegistry = await readRegistry();
const now = new Date();
const flag = ["--full", "--refresh", "--new"].find((f) => process.argv.includes(f));
const scheduled = now.getUTCHours() < 6 && now.getUTCDay() === 1 ? "full" : "new";
const kind = prev === null || prevRegistry.length === 0 ? "full" : (flag?.slice(2) ?? scheduled);
const since = kind === "full" ? null : new Date(Date.parse((prev as Harvest).fetched_at) - 2 * 24 * 3600 * 1000).toISOString();

const out = await runHarvest({
  http: { fetch: (url, init) => fetch(url, init), token, sleep: (ms) => sleep(ms).then(() => undefined) },
  now: now.toISOString(),
  config,
  knownRepos: new Set(lines(await readText("data/known-repos.txt")).map((r) => r.toLowerCase())),
  knownRegistryNames: new Set(lines(await readText("data/known-registry-names.txt"))),
  since,
  refresh: kind === "new" ? "new" : "all",
  prevRepos: prev?.repos ?? {},
  prevRegistry,
  submissions: JSON.parse((await readText("data/submissions.json")) ?? "[]") as Submission[],
  log: (line) => console.log(line),
});

const header = (what: string): string =>
  `# ${what}: everything any harvest has published (kept so items stay refreshed). One per line; add by hand if needed.\n`;
await writeFile("data/harvest.json", `${JSON.stringify(out.harvest, null, 1)}\n`);
const shards = await writeRegistry(out.registryAll);
await writeFile("data/known-repos.txt", header("GitHub repos (lower-case owner/repo)") + out.knownRepos.join("\n") + "\n");
await writeFile("data/known-registry-names.txt", header("Official MCP Registry server names") + out.knownRegistryNames.join("\n") + "\n");
console.log(
  `run: ${kind}; search hits ${out.harvest.search_hits.length}; repos ${Object.keys(out.harvest.repos).length}; ` +
    `Registry in harvest.json ${out.harvest.registry.length}; Registry total ${out.registryAll.length} in ${shards} files`,
);
