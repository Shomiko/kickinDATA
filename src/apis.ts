// API 服务来源：public-apis/public-apis 的 README 表格（MIT），APIs.guru 的 /v2/list.json（CC0 目录）。
// 只发布解析好的表格行和目录里的必要字段（名称、提供方、版本、日期、链接、类别），不发布接口定义和描述。
// API service sources: the public-apis README tables (MIT) and APIs.guru /v2/list.json (CC0 directory). Only the parsed
// table rows and the needed directory fields are published; never API definitions or their descriptions.
import { githubApi, requestJson } from "./http.ts";
import type { Http } from "./http.ts";

export const publicApisRepo = "public-apis/public-apis";
export const apisGuruList = "https://api.apis.guru/v2/list.json";

const unwrap = (cell: string): string => cell.replace(/`/g, "").trim();

/** README 的类别表格 → 行（和 Kick-inPon 的 parsePublicApis 相同）/ the README's category tables → rows */
export interface PublicApiRow {
  category: string;
  name: string;
  url: string;
  description: string;
  auth: string;
  https: string;
  cors: string;
}

export function parsePublicApis(readme: string): PublicApiRow[] {
  const lines = readme.split("\n");
  const start = lines.findIndex((l) => /^## Index\s*$/.test(l));
  if (start < 0) throw new Error("public-apis README: no '## Index' heading");
  const out: PublicApiRow[] = [];
  let category: string | null = null;
  for (const line of lines.slice(start + 1)) {
    const heading = /^### (.+?)\s*$/.exec(line);
    if (heading) {
      category = heading[1] as string;
      continue;
    }
    if (/^## /.test(line)) category = null;
    if (category === null || !line.startsWith("| [")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    const link = /^\[(.+)\]\((\S+)\)$/.exec(cells[0] as string);
    if (!link) continue;
    out.push({ category, name: (link[1] as string).trim(), url: (link[2] as string).trim(), description: cells[1] as string, auth: unwrap(cells[2] as string), https: unwrap(cells[3] as string), cors: unwrap(cells[4] as string) });
  }
  return out;
}

export interface GuruVersion {
  added?: string;
  updated?: string;
  link?: string;
  info?: { title?: string; version?: string; contact?: { url?: string }; "x-apisguru-categories"?: string[]; "x-providerName"?: string; "x-serviceName"?: string };
}
export type GuruList = Record<string, { added?: string; preferred?: string; versions?: Record<string, GuruVersion> }>;


/** 只留 Kick-inPon 用到的字段：首选版本的名称、版本、日期、链接、联系网址、类别、提供方 / keep only the used fields */
export function trimGuru(list: GuruList): GuruList {
  const out: GuruList = {};
  for (const key of Object.keys(list).sort()) {
    const api = list[key];
    const v = api?.preferred ? api.versions?.[api.preferred] : undefined;
    if (!api || !v || !api.preferred) continue;
    const info = v.info ?? {};
    const contactUrl = info.contact?.url;
    out[key] = {
      ...(api.added !== undefined ? { added: api.added } : {}),
      preferred: api.preferred,
      versions: {
        [api.preferred]: {
          ...(v.added !== undefined ? { added: v.added } : {}),
          ...(v.updated !== undefined ? { updated: v.updated } : {}),
          ...(v.link !== undefined ? { link: v.link } : {}),
          info: {
            ...(info.title !== undefined ? { title: info.title } : {}),
            ...(info.version !== undefined ? { version: info.version } : {}),
            ...(typeof contactUrl === "string" ? { contact: { url: contactUrl } } : {}),
            ...(info["x-apisguru-categories"] !== undefined ? { "x-apisguru-categories": info["x-apisguru-categories"] } : {}),
            ...(info["x-providerName"] !== undefined ? { "x-providerName": info["x-providerName"] } : {}),
          },
        },
      },
    };
  }
  return out;
}

/** 抓取两个来源 / fetch both sources */
export async function fetchApiSources(http: Http): Promise<{ public_apis: PublicApiRow[]; apis_guru: GuruList }> {
  const contents = (await requestJson(http, `${githubApi}/repos/${publicApisRepo}/contents/README.md`, { headers: { accept: "application/vnd.github+json" } })) as {
    content?: string;
    encoding?: string;
  };
  if (contents.encoding !== "base64" || typeof contents.content !== "string") throw new Error("public-apis README: unexpected contents response");
  const readme = Buffer.from(contents.content, "base64").toString("utf8");
  const guru = (await requestJson(http, apisGuruList)) as GuruList;
  return { public_apis: parsePublicApis(readme), apis_guru: trimGuru(guru) };
}
