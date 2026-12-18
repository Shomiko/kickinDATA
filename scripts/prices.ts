// Read the open-licensed price tables listed in config/price-sources.json and write data/prices/api-prices.json
// (Kick-inPon PB-52, INC-41). Runs inside the harvest workflow; no schedule of its own.
//
// Only the addresses built from config/price-sources.json are contacted: the source's git address (branch head and,
// for a tree of TOML files, a shallow clone) and its raw file address. Vendor sites are never read.
// The output is written last, in one step: any failure leaves the previous file as it is.
//
// usage: node scripts/prices.ts [--out data/prices/api-prices.json]
// Prints counts only.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { parse as parseToml } from "smol-toml";
import { buildPriceFile, fill, fromLitellm, fromModelsDev } from "../src/prices.ts";
import type { Converted, PriceFile, PriceSource, Stamp, TomlFile } from "../src/prices.ts";

const run = promisify(execFile);
const outFlag = process.argv.indexOf("--out");
const outPath = outFlag === -1 ? "data/prices/api-prices.json" : process.argv[outFlag + 1];
const configPath = process.env.PRICE_SOURCES ?? "config/price-sources.json";

async function branchHead(source: PriceSource): Promise<string> {
  const { stdout } = await run("git", ["ls-remote", source.git_url, `refs/heads/${source.branch}`]);
  const commit = stdout.trim().split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${source.name}: no head for branch ${source.branch}`);
  return commit;
}

async function readJsonFile(source: PriceSource, stamp: Stamp): Promise<Converted> {
  if (!source.raw_url) throw new Error(`${source.name}: raw_url is missing`);
  const url = fill(source.raw_url, { commit: stamp.commit, path: source.path });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${source.name}: ${response.status} reading the table`);
  return fromLitellm(await response.json(), source, stamp);
}

async function tomlFiles(root: string, dir = ""): Promise<TomlFile[]> {
  const out: TomlFile[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await tomlFiles(root, path)));
    else if (entry.isFile() && entry.name.endsWith(".toml")) out.push({ path, data: parseToml(await readFile(join(root, path), "utf8")) });
  }
  return out;
}

async function readTomlTree(source: PriceSource, fetchedAt: string): Promise<{ stamp: Stamp; converted: Converted }> {
  const dir = await mkdtemp(join(tmpdir(), "prices-"));
  try {
    await run("git", ["clone", "--quiet", "--depth", "1", "--branch", source.branch, source.git_url, dir]);
    const { stdout } = await run("git", ["-C", dir, "rev-parse", "HEAD"]);
    const stamp = { commit: stdout.trim(), fetched_at: fetchedAt };
    return { stamp, converted: fromModelsDev(await tomlFiles(join(dir, source.path)), source, stamp) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const config = JSON.parse(await readFile(configPath, "utf8")) as { sources: PriceSource[] };
const fetchedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const parts: Array<{ source: PriceSource; stamp: Stamp; converted: Converted }> = [];
for (const source of config.sources) {
  if (source.kind === "json_file") {
    const stamp = { commit: await branchHead(source), fetched_at: fetchedAt };
    parts.push({ source, stamp, converted: await readJsonFile(source, stamp) });
  } else if (source.kind === "toml_tree") {
    parts.push({ source, ...(await readTomlTree(source, fetchedAt)) });
  } else {
    throw new Error(`${(source as PriceSource).name}: unknown kind`);
  }
}
for (const { source, converted } of parts) {
  if (converted.stats.priced === 0) throw new Error(`${source.name}: no priced entry was read`);
}

let previous: PriceFile | null = null;
try {
  previous = JSON.parse(await readFile(outPath, "utf8")) as PriceFile;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
const file = buildPriceFile(parts, previous);
await mkdir(dirname(outPath), { recursive: true });
await writeFile(`${outPath}.tmp`, `${JSON.stringify(file)}\n`);
await rename(`${outPath}.tmp`, outPath);
for (const s of file.sources) {
  console.log(`${s.name}: ${s.stats.entries} entries, ${s.stats.priced} priced, ${s.stats.no_price} without a price, ${s.stats.not_a_model} not a model, commit ${s.commit.slice(0, 7)}`);
}
