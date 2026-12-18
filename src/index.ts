// HTTP API. Static pages in /public are served by Workers Assets; only /api/* reaches here.
import type { Env, Report } from "./types";
export { AnalyzeWorkflow } from "./workflow";
import { reportKey } from "./workflow";
import { pingAi } from "./ai";

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

interface Job { id: string; startedAt: string }

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/api/health") {
      const gh = env.GITHUB_TOKEN
        ? await fetch(`${env.GITHUB_API_URL || "https://api.github.com"}/rate_limit`, {
            headers: { "User-Agent": "skillproof", Authorization: `Bearer ${env.GITHUB_TOKEN}` },
          }).then(async (r) => (r.ok ? `ok (${((await r.json()) as { rate: { remaining: number } }).rate.remaining} requests left this hour)` : `GitHub ${r.status}`))
        : "GITHUB_TOKEN secret is not set";
      return json({ github: gh, ai: await pingAi(env), provider: env.AI_PROVIDER || "gemini", model: (env.AI_PROVIDER || "gemini") === "claude" ? env.CLAUDE_MODEL || "claude-opus-5-5" : env.GEMINI_MODEL || "gemini-flash-latest" });
    }
    // /api/<action>/<login>            whole-user portfolio
    // /api/<action>/<owner>/<repo>     single-project page
    const m = url.pathname.match(/^\/api\/(report|analyze|status)\/([^/]+)(?:\/([^/]+))?\/?$/);
    if (!m) return url.pathname.startsWith("/api/") ? json({ error: "Not found" }, 404) : env.ASSETS.fetch(req);
    const [, action, rawLogin, rawRepo] = m;
    if (!LOGIN.test(rawLogin)) return json({ error: "That is not a valid GitHub username." }, 400);
    if (rawRepo && (!REPO.test(rawRepo) || rawRepo === "." || rawRepo === "..")) return json({ error: "That is not a valid repository name." }, 400);
    const login = rawLogin.toLowerCase();
    const repo = rawRepo?.toLowerCase();
    const key = reportKey(login, repo); // report:<login> or report:<login>/<repo>
    const jobKey = key.replace(/^report:/, "job:");

    if (action === "report" && req.method === "GET") {
      const report = await env.REPORTS.get(key, "json");
      if (report) return json(report);
      // A project already read as part of its owner's portfolio needs no new analysis.
      if (repo) {
        const parent = await env.REPORTS.get<Report>(reportKey(login), "json");
        const derived = parent && projectFromUser(parent, repo);
        if (derived) return json(derived);
      }
      return json({ error: "No report yet", status: await jobStatus(env, jobKey) }, 404);
    }

    if (action === "status" && req.method === "GET") {
      return json(await jobStatus(env, jobKey));
    }

    if (action === "analyze" && req.method === "POST") {
      const status = await jobStatus(env, jobKey);
      if (status.state === "running" || status.state === "queued") return json(status, 202);

      // Reuse a fresh report instead of spending GitHub and AI quota again.
      const cacheHours = Number(env.CACHE_HOURS || 24);
      const existing = await env.REPORTS.get<Report>(key, "json");
      // A report whose AI review failed may be rebuilt at once instead of waiting out the cache.
      const aiFailed = existing && (existing.repos.some((r) => r.aiError) || existing.notes.some((n) => /AI review.*did not run/.test(n)));
      if (existing && !aiFailed && Date.now() - Date.parse(existing.generatedAt) < cacheHours * 3600e3) {
        return json({ state: "complete", generatedAt: existing.generatedAt, cached: true });
      }

      if (!env.GITHUB_TOKEN) return json({ error: "Server is missing its GitHub token." }, 500);
      const exists = await fetch(`${env.GITHUB_API_URL || "https://api.github.com"}/users/${login}`, {
        headers: { "User-Agent": "skillproof", Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
      });
      if (exists.status === 404) return json({ error: "No GitHub user with that name." }, 404);
      if (repo) {
        const r = await fetch(`${env.GITHUB_API_URL || "https://api.github.com"}/repos/${login}/${repo}`, {
          headers: { "User-Agent": "skillproof", Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
        });
        if (r.status === 404) return json({ error: "No public repository with that name." }, 404);
        if (r.ok) {
          const j = (await r.json()) as { private?: boolean; size?: number };
          if (j.private) return json({ error: "Only public repositories can be shown." }, 403);
          if (!j.size) return json({ error: "That repository is empty." }, 400);
        }
      }
      if (!exists.ok) return json({ error: "GitHub did not answer. Try again in a minute." }, 502);

      const id = `${login}${repo ? "--" + repo.replace(/[^a-z0-9_-]/g, "_") : ""}-${Date.now()}`.slice(0, 100);
      await env.ANALYZE.create({ id, params: { login, repo } });
      await env.REPORTS.put(jobKey, JSON.stringify({ id, startedAt: new Date().toISOString() } satisfies Job), {
        expirationTtl: 6 * 3600,
      });
      return json({ state: "queued", id }, 202);
    }

    return json({ error: "Method not allowed" }, 405);
  },
};

async function jobStatus(env: Env, jobKey: string) {
  const job = await env.REPORTS.get<Job>(jobKey, "json");
  if (!job) return { state: "none" as const };
  try {
    const inst = await env.ANALYZE.get(job.id);
    const s = await inst.status();
    const state =
      s.status === "complete" ? "complete" :
      s.status === "errored" || s.status === "terminated" ? "failed" :
      s.status === "queued" ? "queued" : "running";
    return { state, startedAt: job.startedAt, error: s.error ? String((s.error as { message?: string }).message ?? s.error) : undefined };
  } catch {
    return { state: "none" as const };
  }
}

function projectFromUser(r: Report, repo: string): Report | null {
  const p = r.repos.find((x) => x.repo.name.toLowerCase() === repo);
  if (!p) return null;
  const name = p.repo.name;
  return {
    ...r,
    kind: "project",
    project: p.repo.fullName,
    repos: [p],
    skills: r.skills
      .filter((s) => s.repos.includes(name))
      .map((s) => ({ ...s, repos: [name], evidence: s.evidence.filter((e) => e.repo === name) })),
    flags: r.flags.filter((f) => f.repo === name),
    vulnerabilities: r.vulnerabilities.filter((v) => v.repo === name),
    otherRepos: [],
    mergedPrs: [],
    notes: r.notes.filter((n) => !n.startsWith("AI review of ") || n.startsWith(`AI review of ${name} `)),
    totals: { ...r.totals, reposAnalyzed: 1 },
  };
}
