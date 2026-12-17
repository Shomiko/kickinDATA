// Preloaded (node --import) by tests/state.test.ts into a child process that runs scripts/submission.ts: replaces the
// global fetch with a fake GitHub REST API, so the real script runs offline. FAKE_GITHUB_REPOS is a JSON object:
// lower-case owner/repo → the body of GET /repos/{owner}/{repo}. Any other repo answers 404; any other URL throws.
const repos = JSON.parse(process.env.FAKE_GITHUB_REPOS ?? "{}") as Record<string, unknown>;

globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const m = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/?#]+)$/.exec(url);
  if (!m) throw new Error(`real network request in a test: ${url}`);
  const hit = repos[(m[1] as string).toLowerCase()];
  const body = hit === undefined ? { message: "Not Found" } : hit;
  return new Response(JSON.stringify(body), { status: hit === undefined ? 404 : 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
