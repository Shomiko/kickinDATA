// One harvest: source metadata fetched from official APIs and published as data/harvest.json.
// Metadata (names, links, stars, licences, the source's own one-line description, Registry install info with e-mail
// addresses replaced by [email]) and the rows of the public-apis README's category tables (src/apis.ts: the one file
// that is read). No file text is published.
//
// Nothing here decides what Kickinpon lists, and Kickinpon does not read this repository automatically (README,
// "Changing what is harvested").
// The shape is the contract with Kickinpon's src/import/harvest.ts; bump `harvestFormat` in both when it changes.
import { fetchApiSources } from "./apis.ts";
import type { GuruList, PublicApiRow } from "./apis.ts";
import type { Http } from "./http.ts";
import { fetchRepoFacts, fetchRepoStars, githubRepoOf, listRegistry, registryServerFacts, searchTopic } from "./sources.ts";
import type { RegistryServer, RepoFacts } from "./sources.ts";
import type { Submission } from "./submission.ts";

/** 2: adds `submissions` (author submissions, PB-34) */
export const harvestFormat = 2;

export interface Harvest {
  format: number;
  fetched_at: string;
  mode: "full" | "incremental";
  since: string | null;
  /** all = every repo's facts fetched now; new = only repos not in the previous harvest, the rest carried over */
  refresh: "all" | "new";
  search_hits: { topic: string; repo: string }[];
  registry: RegistryServer[];
  repos: Record<string, RepoFacts | null>;
  curated_registry: Record<string, { server: RegistryServer; first_published_at: string }>;
  apis?: { public_apis: PublicApiRow[]; apis_guru: GuruList };
  /** Accepted author submissions (data/submissions.json); their repos always have full facts */
  submissions: Submission[];
}

export interface HarvestConfig {
  /** GitHub topics searched, and the star threshold */
  topics: string[];
  minStars: number;
  /** Curated repos (owner/repo) and Registry server names: always fetched */
  curatedRepos: string[];
  curatedRegistryNames: string[];
}

export interface HarvestInput {
  http: Http;
  now: string;
  config: HarvestConfig;
  /** Repos that get full facts in every harvest: fetched now when refresh is all, carried over from prevRepos when it is new (everything ever listed; lower-case owner/repo) */
  knownRepos: ReadonlySet<string>;
  /** Registry names always kept in the published list (everything ever listed) */
  knownRegistryNames: ReadonlySet<string>;
  /** null = read the whole Registry; otherwise only servers updated since then */
  since: string | null;
  /** all = fetch facts for every repo; new = only for repos missing from prevRepos (the rest are carried over) */
  refresh?: "all" | "new";
  prevRepos?: Readonly<Record<string, RepoFacts | null>>;
  /** The previous full Registry list (data/registry/); updated servers replace their old entries */
  prevRegistry?: readonly RegistryServer[];
  /** Accepted author submissions; their repos are fetched in full */
  submissions?: readonly Submission[];
  log?: (line: string) => void;
}

const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** E-mail addresses become [email] (same as Kickinpon's withoutEmails) */
export function withoutEmails<T>(value: T): T {
  if (typeof value === "string") return value.replace(emailRe, "[email]") as T;
  if (Array.isArray(value)) return value.map((v: unknown) => withoutEmails(v)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutEmails(v)])) as T;
  }
  return value;
}

/** Every field but the name and repository link (a git@ link would look like an address) */
const scrub = (s: RegistryServer): RegistryServer => ({ ...withoutEmails(s), name: s.name, repository_url: s.repository_url });
const scrubFacts = (f: RepoFacts | null): RepoFacts | null => (f === null ? null : { ...f, description: withoutEmails(f.description) });

/** GitHub repos of active latest Registry servers (lower-case) */
export function registryRepos(registry: readonly RegistryServer[]): string[] {
  const set = new Set<string>();
  for (const s of registry) {
    if (s.status !== "active" || !s.is_latest) continue;
    if (s.repository_source !== null && s.repository_source !== "github") continue;
    const repo = githubRepoOf(s.repository_url);
    if (repo) set.add(repo.toLowerCase());
  }
  return [...set].sort();
}

/**
 * Keep the Registry servers the import can use: a known name, or a GitHub repo with full facts. The rest (repo below
 * the star threshold, gone, or not on GitHub) cannot change the import and is left out. Same as Kickinpon's pruneRegistry.
 */
export function pruneRegistry(
  registry: readonly RegistryServer[],
  repos: Readonly<Record<string, RepoFacts | null>>,
  knownNames: ReadonlySet<string>,
): RegistryServer[] {
  return registry.filter((s) => {
    if (knownNames.has(s.name)) return true;
    if (s.repository_source !== null && s.repository_source !== "github") return false;
    const repo = githubRepoOf(s.repository_url);
    const f = repo ? repos[repo.toLowerCase()] : undefined;
    return f !== undefined && f !== null && f.url !== "";
  });
}

export interface HarvestOutput {
  harvest: Harvest;
  /** Every Registry server (latest version, e-mails replaced), sorted by name: published in data/registry/ */
  registryAll: RegistryServer[];
  /** Repos and Registry names to remember for the next runs */
  knownRepos: string[];
  knownRegistryNames: string[];
}

export async function runHarvest(input: HarvestInput): Promise<HarvestOutput> {
  const { http, config } = input;
  const say = input.log ?? ((): void => undefined);

  const searchHits: { topic: string; repo: string }[] = [];
  for (const topic of config.topics) {
    const repos = await searchTopic(http, topic, config.minStars, say);
    say(`GitHub topic:${topic} → ${repos.length}`);
    for (const repo of repos) searchHits.push({ topic, repo });
  }
  const mode = input.since === null ? "full" : "incremental";
  const registry = await listRegistry(http, input.since ?? undefined);
  say(mode === "full" ? `Registry → ${registry.length}` : `Registry (updated since ${input.since}) → ${registry.length}`);

  // Full facts: curated, known and search-hit repos; Registry repos get a cheap star check first
  const full = new Set<string>([...config.curatedRepos.map((r) => r.toLowerCase()), ...input.knownRepos, ...searchHits.map((h) => h.repo.toLowerCase()), ...(input.submissions ?? []).map((s) => s.repo.toLowerCase())]);
  const light = await fetchRepoStars(http, registryRepos(registry).filter((r) => !full.has(r)));
  for (const [key, v] of light) if (v !== null && v.stars >= config.minStars) full.add(key);
  const refresh = input.refresh ?? "all";
  const prevRepos = input.prevRepos ?? {};
  const toFetch = refresh === "all" ? [...full] : [...full].filter((r) => !(r in prevRepos));
  const fetched = await fetchRepoFacts(http, toFetch.sort());
  const repos: Record<string, RepoFacts | null> = {};
  for (const key of [...full].sort()) repos[key] = scrubFacts(fetched.has(key) ? (fetched.get(key) ?? null) : (prevRepos[key] ?? null));
  say(`GitHub repos with full facts → ${Object.keys(repos).length} (fetched now: ${toFetch.length})`);

  const curated: Harvest["curated_registry"] = {};
  for (const name of config.curatedRegistryNames) {
    const facts = await registryServerFacts(http, name);
    curated[name] = { ...facts, server: scrub(facts.server) };
  }

  // API sources: a failure there must not block the main harvest; the import keeps last run's API file
  let apis: Harvest["apis"];
  try {
    apis = await fetchApiSources(http);
    say(`API sources → public-apis ${apis.public_apis.length}, APIs.guru ${Object.keys(apis.apis_guru).length}`);
  } catch (error) {
    say(`API sources failed, left out: ${(error as Error).message}`);
  }

  const knownNames = new Set([...input.knownRegistryNames, ...config.curatedRegistryNames]);
  const published = pruneRegistry(registry, repos, knownNames).map(scrub);
  for (const s of published) knownNames.add(s.name);
  const known = new Set(input.knownRepos);
  for (const [key, f] of Object.entries(repos)) {
    known.add(key);
    if (f) known.add(f.repo.toLowerCase());
  }
  say(`Registry servers published → ${published.length}`);

  // The full Registry list: a full read replaces it; an incremental read updates servers by name
  const byName = new Map<string, RegistryServer>(mode === "full" ? [] : (input.prevRegistry ?? []).map((s) => [s.name, s]));
  for (const s of registry) byName.set(s.name, scrub(s));
  const registryAll = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const harvest: Harvest = {
    format: harvestFormat,
    fetched_at: input.now,
    mode,
    since: input.since,
    refresh,
    search_hits: searchHits,
    registry: published.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    repos,
    curated_registry: curated,
    ...(apis ? { apis } : {}),
    submissions: [...(input.submissions ?? [])].sort((a, b) => a.issue - b.issue),
  };
  return { harvest, registryAll, knownRepos: [...known].sort(), knownRegistryNames: [...knownNames].sort() };
}
