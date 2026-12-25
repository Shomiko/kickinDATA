// Price records from open-licensed public price tables (Kick-inPon PB-52, INC-41).
// Pure functions: no network, no files. scripts/prices.ts does the reading and writing.
// Facts only: every priced entry of a source becomes one record; nothing is filtered by vendor or price, nothing is
// ranked, and when two sources price the same model both records stay, each with its own link.

export interface PriceSource {
  name: string;
  title: string;
  kind: "json_file" | "toml_tree";
  repo: string;
  branch: string;
  path: string;
  git_url: string;
  raw_url?: string;
  blob_url: string;
  license: string;
  license_url: string;
  license_note?: string;
  license_checked_on: string;
  currency: string;
  currency_basis: string;
}

export interface PriceItem {
  /** Where the number sits in the source entry, e.g. "input_cost_per_token" or "text.input.cache.read" */
  item: string;
  amount: number;
  currency: string;
  /** What one `amount` buys, e.g. "token", "1M tokens", "second", "1K searches" */
  unit: string;
  /** The source's own condition for this price (models.dev overrides), copied as it is */
  when?: unknown;
}

export interface PriceRecord {
  source: string;
  /** The entry's own key in the source: the JSON key, or the file path under the source tree without ".toml" */
  key: string;
  vendor: string;
  model: string;
  /** models.dev base_model, copied as it is: "<maker>/<the model's own name>". Absent when the entry has none */
  base_model?: string;
  prices: PriceItem[];
  /** models.dev cost.multipliers, copied as they are (factors, not prices) */
  multipliers?: unknown;
  url: string;
  commit: string;
  fetched_at: string;
}

export interface SourceStats {
  entries: number;
  priced: number;
  no_price: number;
  /** Entries that are not a model (the table's own field documentation) */
  not_a_model: number;
}

export interface Converted {
  records: PriceRecord[];
  stats: SourceStats;
}

export interface Stamp {
  commit: string;
  fetched_at: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
}

/** LiteLLM names the unit in the key: "input_cost_per_token" → "token"; "input_cost_per_token_batches" → "token_batches" */
function litellmUnit(key: string): string {
  const at = key.indexOf("_per_");
  if (at !== -1) return key.slice(at + "_per_".length);
  // "cache_read_input_token_cost_batches" → "token_batches"
  const token = /_token_cost(_.+)?$/.exec(key);
  return token ? `token${token[1] ?? ""}` : "not named by the source key";
}

/** Every number under a key that names a cost or a price, with its path */
function litellmItems(entry: Record<string, unknown>, currency: string): PriceItem[] {
  const out: PriceItem[] = [];
  const walk = (value: unknown, path: string[], costKey: string | null): void => {
    if (typeof value === "number") {
      if (costKey !== null) out.push({ item: path.join("."), amount: value, currency, unit: litellmUnit(costKey) });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...path, String(i)], costKey));
      return;
    }
    if (isObject(value)) {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k], /cost|price/i.test(k) ? k : costKey);
    }
  };
  walk(entry, [], null);
  return out;
}

/** The entry of the LiteLLM table that documents the fields; it is not a model */
export const litellmSpecKey = "sample_spec";

export function fromLitellm(table: unknown, source: PriceSource, stamp: Stamp): Converted {
  if (!isObject(table)) throw new Error("litellm: the table is not a JSON object");
  const url = fill(source.blob_url, { commit: stamp.commit, path: source.path });
  const records: PriceRecord[] = [];
  const stats: SourceStats = { entries: 0, priced: 0, no_price: 0, not_a_model: 0 };
  for (const [key, entry] of Object.entries(table)) {
    stats.entries += 1;
    if (key === litellmSpecKey || !isObject(entry)) {
      stats.not_a_model += 1;
      continue;
    }
    const prices = litellmItems(entry, source.currency);
    if (prices.length === 0) {
      stats.no_price += 1;
      continue;
    }
    stats.priced += 1;
    const vendor = typeof entry.litellm_provider === "string" ? entry.litellm_provider : "";
    records.push({ source: source.name, key, vendor, model: key, prices, url, commit: stamp.commit, fetched_at: stamp.fetched_at });
  }
  records.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { records, stats };
}

/** models.dev units (AGENTS.md "Cost (always USD)") */
const tokenUnit = "1M tokens";
const webSearchUnit = "1K searches";

function modelsDevItems(cost: Record<string, unknown>, currency: string): PriceItem[] {
  const out: PriceItem[] = [];
  const walk = (value: unknown, path: string[], unit: string, when: unknown): void => {
    if (typeof value === "number") {
      // "price" is the table's own number: name the item by the table
      const named = path[path.length - 1] === "price" && path.length > 1 ? path.slice(0, -1) : path;
      const item: PriceItem = { item: named.join("."), amount: value, currency, unit };
      if (when !== undefined) item.when = when;
      out.push(item);
      return;
    }
    if (!isObject(value)) return;
    const here = typeof value.unit === "string" ? value.unit : unit;
    for (const [k, v] of Object.entries(value)) {
      if (k === "unit" || k === "when") continue;
      if (k === "overrides" && Array.isArray(v)) {
        for (const override of v) if (isObject(override)) walk(override, path, here, override.when ?? null);
        continue;
      }
      walk(v, [...path, k], here, when);
    }
  };
  for (const [k, v] of Object.entries(cost)) {
    if (k === "multipliers") continue;
    walk(v, [k], k === "web_search" ? webSearchUnit : tokenUnit, undefined);
  }
  return out;
}

export interface TomlFile {
  /** Path under the source tree, e.g. "anthropic/models/claude-sonnet-5.toml" */
  path: string;
  data: unknown;
}

/** models.dev: one record per providers/<provider>/models/<model>.toml with a cost table */
export function fromModelsDev(files: TomlFile[], source: PriceSource, stamp: Stamp): Converted {
  const records: PriceRecord[] = [];
  const stats: SourceStats = { entries: 0, priced: 0, no_price: 0, not_a_model: 0 };
  const providerNames = new Map<string, string>();
  for (const file of files) {
    const match = /^([^/]+)\/provider\.toml$/.exec(file.path);
    if (match && isObject(file.data) && typeof file.data.name === "string") providerNames.set(match[1], file.data.name);
  }
  for (const file of files) {
    const match = /^([^/]+)\/models\/(.+)\.toml$/.exec(file.path);
    if (!match) continue;
    stats.entries += 1;
    const cost = isObject(file.data) ? file.data.cost : undefined;
    const prices = isObject(cost) ? modelsDevItems(cost, source.currency) : [];
    if (prices.length === 0) {
      stats.no_price += 1;
      continue;
    }
    stats.priced += 1;
    const record: PriceRecord = {
      source: source.name,
      // without ".toml": "name@default.toml" would read as an e-mail address to the O3 check
      key: file.path.replace(/\.toml$/, ""),
      vendor: providerNames.get(match[1]) ?? match[1],
      model: match[2],
      prices,
      url: fill(source.blob_url, { commit: stamp.commit, path: `${source.path}/${file.path}`.split("/").map(encodeURIComponent).join("/") }),
      commit: stamp.commit,
      fetched_at: stamp.fetched_at,
    };
    if (isObject(file.data) && typeof file.data.base_model === "string" && file.data.base_model !== "") record.base_model = file.data.base_model;
    if (isObject(cost) && cost.multipliers !== undefined) record.multipliers = cost.multipliers;
    records.push(record);
  }
  records.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { records, stats };
}

export interface PriceFile {
  format: "kickindata-prices/1";
  note: string;
  sources: Array<{
    name: string;
    title: string;
    repo: string;
    path: string;
    license: string;
    license_url: string;
    license_checked_on: string;
    currency: string;
    currency_basis: string;
    commit: string;
    fetched_at: string;
    stats: SourceStats;
  }>;
  records: PriceRecord[];
}

export const priceNote =
  "Prices copied from open-licensed public tables, each record with its source link and commit. The tables are community-maintained second-hand data and can differ from the vendor's own page. Nothing is filtered, ranked or compared.";

/** What a record says once the stamp (commit, read time, link) is taken away: equal content means the source did not change */
function content(records: PriceRecord[]): string {
  return JSON.stringify(records.map(({ commit: _commit, fetched_at: _fetched, url: _url, ...rest }) => rest));
}

/**
 * Put the sources together. A source whose content is the same as in the previous file keeps its previous records,
 * commit and read time, so the file changes only when a price table changes.
 */
export function buildPriceFile(
  parts: Array<{ source: PriceSource; stamp: Stamp; converted: Converted }>,
  previous: PriceFile | null,
): PriceFile {
  const file: PriceFile = { format: "kickindata-prices/1", note: priceNote, sources: [], records: [] };
  for (const { source, stamp, converted } of parts) {
    const before = previous?.records.filter((r) => r.source === source.name) ?? [];
    const beforeSource = previous?.sources.find((s) => s.name === source.name);
    const same = beforeSource !== undefined && before.length > 0 && content(before) === content(converted.records);
    file.sources.push({
      name: source.name,
      title: source.title,
      repo: source.repo,
      path: source.path,
      license: source.license,
      license_url: source.license_url,
      license_checked_on: source.license_checked_on,
      currency: source.currency,
      currency_basis: source.currency_basis,
      commit: same ? beforeSource.commit : stamp.commit,
      fetched_at: same ? beforeSource.fetched_at : stamp.fetched_at,
      stats: converted.stats,
    });
    file.records.push(...(same ? before : converted.records));
  }
  return file;
}
