// One Workflow instance builds one report. Each step stays under the Workers free
// plan's 50 outside requests, and steps retry on their own when GitHub or the AI
// provider asks us to slow down.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { AiRateLimit, buildPrompt, providerLabel, reviewRepo } from "./ai";
import { GitHub, GitHubError, permalink } from "./github";
import {
  isVendored,
  looksLikeTutorialName,
  parseManifest,
  pickFiles,
  practiceSignals,
  scanSecrets,
  skillsFromDeps,
  type TreeEntry,
} from "./rules";
import type {
  AiPortfolio,
  AiRepoReview,
  Portfolio,
  Env,
  Evidence,
  FileSample,
  Flag,
  Level,
  RepoFacts,
  RepoReport,
  RepoSummary,
  Report,
  SkillEntry,
  Vulnerability,
} from "./types";

const newGitHub = (env: Env) => new GitHub(env.GITHUB_TOKEN, env.GITHUB_API_URL || undefined, env.GITHUB_RAW_URL || undefined);

export interface Params {
  login: string;
  repo?: string; // set for a single-project page (owner = login)
}

export const reportKey = (login: string, repo?: string) => `report:${login.toLowerCase()}${repo ? "/" + repo.toLowerCase() : ""}`;

const RETRY = { retries: { limit: 4, delay: "20 seconds" as const, backoff: "exponential" as const }, timeout: "5 minutes" as const };

export class AnalyzeWorkflow extends WorkflowEntrypoint<Env, Params> {
  async run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<{ login: string; ok: true }> {
    const { login, repo: onlyRepo } = event.payload;
    const maxRepos = Math.min(10, Math.max(1, Number(this.env.MAX_REPOS || 6)));

    const profile = await step.do("profile", RETRY, () => collectProfile(this.env, login, maxRepos, onlyRepo));

    const facts: RepoFacts[] = [];
    for (const repo of profile.selected) {
      const f = await step.do(`repo ${repo.name}`, RETRY, async () => {
        try {
          return await collectRepo(this.env, login, repo);
        } catch (e) {
          if (e instanceof GitHubError && e.retryAfter) throw e; // let the step retry later
          return null; // one broken repo must not sink the report
        }
      });
      if (f) facts.push(f);
    }

    const reviews: (AiRepoReview | null)[] = [];
    const aiErrors: (string | null)[] = [];
    for (const f of facts) {
      const r = await step.do(`ai ${f.repo.name}`, { ...RETRY, retries: { ...RETRY.retries, limit: 3, delay: "40 seconds" } }, async (): Promise<{ review: AiRepoReview | null; error: string | null }> => {
        if (!f.samples.length) return { review: null, error: "No source files small enough to review were found." };
        const readme = f.samples.find((s) => s.path === "README")?.text ?? null;
        const files = f.samples.filter((s) => s.path !== "README");
        try {
          const review = await reviewRepo(this.env, buildPrompt(f.repo.fullName, readme, files, { tree: f.treePaths, commits: f.commitLog, releases: f.releases }));
          return { review, error: review ? null : `AI is not configured (AI_PROVIDER=${this.env.AI_PROVIDER || "gemini"}, key ${this.env.GEMINI_API_KEY || this.env.ANTHROPIC_API_KEY ? "set" : "missing"}).` };
        } catch (e) {
          if (e instanceof AiRateLimit) throw e; // retry with backoff
          console.error("AI review failed", f.repo.fullName, String(e));
          return { review: null, error: String(e instanceof Error ? e.message : e).slice(0, 300) };
        }
      }).catch((e) => ({ review: null, error: `AI provider kept refusing after retries, usually the free-tier rate limit or daily quota: ${String(e instanceof Error ? e.message : e).slice(0, 200)}` }));
      reviews.push(r.review);
      aiErrors.push(r.error);
    }

    await step.do("save", RETRY, async () => {
      const report = assemble(this.env, login, profile, facts, reviews, onlyRepo, aiErrors);
      await this.env.REPORTS.put(reportKey(login, onlyRepo), JSON.stringify(report));
      return true;
    });
    return { login, ok: true };
  }
}

// ---------- step 1: profile and repo list ----------

interface GhUser { login: string; name: string | null; avatar_url: string; html_url: string; bio: string | null; created_at: string; public_repos: number; followers: number; type: string }
interface GhRepo { name: string; full_name: string; html_url: string; description: string | null; fork: boolean; stargazers_count: number; language: string | null; size: number; created_at: string; pushed_at: string; default_branch: string; license: { spdx_id: string } | null; archived: boolean }

async function collectProfile(env: Env, login: string, maxRepos: number, onlyRepo?: string) {
  const gh = newGitHub(env);
  const user = await gh.json<GhUser>(`/users/${encodeURIComponent(login)}`);
  const repos: GhRepo[] = [];
  if (onlyRepo) repos.push(await gh.json<GhRepo>(`/repos/${encodeURIComponent(login)}/${encodeURIComponent(onlyRepo)}`));
  else for (let page = 1; page <= 3; page++) {
    const batch = await gh.json<GhRepo[]>(`/users/${encodeURIComponent(login)}/repos?per_page=100&sort=pushed&type=owner&page=${page}`);
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  const summary = (r: GhRepo): RepoSummary => ({
    name: r.name, fullName: r.full_name, url: r.html_url, description: r.description, fork: r.fork,
    stars: r.stargazers_count, language: r.language, sizeKb: r.size, createdAt: r.created_at, pushedAt: r.pushed_at,
    defaultBranch: r.default_branch, license: r.license?.spdx_id && r.license.spdx_id !== "NOASSERTION" ? r.license.spdx_id : null,
  });
  // Rank the user's own repos: recent, substantial and starred ones first.
  const now = Date.now();
  const own = repos
    .filter((r) => !r.fork && r.size > 0 && r.name.toLowerCase() !== login.toLowerCase())
    .map((r) => {
      const ageMonths = (now - Date.parse(r.pushed_at)) / 2.6e9;
      const score = Math.log10(1 + r.size) * 2 + Math.log10(1 + r.stargazers_count) * 3 - ageMonths * 0.15;
      return { r, score };
    })
    .sort((a, b) => b.score - a.score);
  const selected = onlyRepo ? repos.map(summary) : own.slice(0, maxRepos).map((x) => summary(x.r));

  // Merged pull requests to other people's projects: strong evidence of real collaboration.
  let mergedPrs: Report["mergedPrs"] = [];
  let mergedTotal = 0;
  const q = encodeURIComponent(`author:${login} type:pr is:merged -user:${login}`);
  const search = onlyRepo ? null : await gh.maybe<{ total_count: number; items: { title: string; html_url: string; repository_url: string; pull_request?: { merged_at: string | null } }[] }>(
    `/search/issues?q=${q}&per_page=20&sort=updated`,
  );
  if (search) {
    mergedTotal = search.total_count;
    mergedPrs = search.items.map((i) => ({
      title: i.title.slice(0, 200), url: i.html_url, repo: i.repository_url.replace("https://api.github.com/repos/", ""),
      mergedAt: i.pull_request?.merged_at ?? null,
    }));
  }

  return {
    user: {
      name: user.name, avatarUrl: user.avatar_url, htmlUrl: user.html_url, bio: user.bio, createdAt: user.created_at,
      publicRepos: user.public_repos, followers: user.followers,
    },
    reposOwned: repos.filter((r) => !r.fork).length,
    forks: repos.filter((r) => r.fork).length,
    selected,
    others: repos
      .filter((r) => !selected.some((s) => s.name === r.name))
      .slice(0, 60)
      .map((r) => ({ name: r.name, url: r.html_url, fork: r.fork, language: r.language, pushedAt: r.pushed_at })),
    mergedPrs,
    mergedTotal,
  };
}

// ---------- step 2: one repository ----------

interface GhCommit { sha: string; html_url: string; commit: { author: { date: string; email: string }; committer: { date: string }; message?: string }; author: { login: string } | null; stats?: { additions: number }; files?: unknown[] }

async function collectRepo(env: Env, login: string, repo: RepoSummary): Promise<RepoFacts> {
  const gh = newGitHub(env);
  const base = `/repos/${repo.fullName}`;
  const me = login.toLowerCase();

  const head = await gh.json<GhCommit>(`${base}/commits/${encodeURIComponent(repo.defaultBranch)}`);
  const sha = head.sha;

  const languages = (await gh.maybe<Record<string, number>>(`${base}/languages`)) ?? {};
  const contributors = (await gh.maybe<{ login?: string; contributions: number }[]>(`${base}/contributors?per_page=100&anon=1`)) ?? [];
  const total = contributors.reduce((a, c) => a + c.contributions, 0);
  const mine = contributors.find((c) => c.login?.toLowerCase() === me)?.contributions ?? 0;

  // Total commit count and the very first commit, via the Link header.
  const firstPageRes = await gh.raw(`${base}/commits?per_page=1&sha=${sha}`);
  const lastPage = GitHub.lastPage(firstPageRes) ?? 1;
  let firstCommit: RepoFacts["firstCommit"];
  const oldest = lastPage > 1 ? await gh.json<GhCommit[]>(`${base}/commits?per_page=1&sha=${sha}&page=${lastPage}`) : ((await firstPageRes.json()) as GhCommit[]);
  if (oldest[0]) {
    const c = await gh.json<GhCommit>(`${base}/commits/${oldest[0].sha}`);
    firstCommit = {
      sha: c.sha, date: c.commit.author.date, additions: c.stats?.additions ?? 0, files: c.files?.length ?? 0, url: c.html_url,
      byUser: c.author?.login?.toLowerCase() === me,
    };
  }

  const userCommits = (await gh.maybe<GhCommit[]>(`${base}/commits?author=${encodeURIComponent(login)}&per_page=100&sha=${sha}`)) ?? [];

  const releasesRaw = (await gh.maybe<{ tag_name: string; name: string | null; published_at: string; html_url: string }[]>(`${base}/releases?per_page=10`)) ?? [];

  const treeRes = await gh.maybe<{ tree: TreeEntry[]; truncated: boolean }>(`${base}/git/trees/${sha}?recursive=1`);
  const tree = treeRes?.tree ?? [];
  const practice = practiceSignals(tree);
  const { manifests, sources } = pickFiles(tree);

  // README (rendered raw by the API).
  const samples: FileSample[] = [];
  const readmeRes = await gh.raw(`${base}/readme`);
  if (readmeRes.ok) {
    const j = (await readmeRes.json()) as { content?: string; encoding?: string };
    if (j.content && j.encoding === "base64") {
      const text = new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
      samples.push({ path: "README", size: text.length, text: text.slice(0, 8000), lines: text.split("\n").length });
    }
  }

  const deps: RepoFacts["dependencies"] = [];
  for (const p of manifests) {
    const text = await gh.file(repo.fullName, sha, p);
    if (text) deps.push(...parseManifest(p, text));
  }

  const vulns: Vulnerability[] = [];
  for (const p of sources) {
    const text = await gh.file(repo.fullName, sha, p);
    if (!text) continue;
    const sample: FileSample = { path: p, size: text.length, text, lines: text.split("\n").length };
    // Did the user write this file? One commit by them touching it is enough to cite it.
    const touched = await gh.maybe<GhCommit[]>(`${base}/commits?path=${encodeURIComponent(p)}&author=${encodeURIComponent(login)}&per_page=1&sha=${sha}`);
    if (touched?.[0]) sample.userCommitUrl = touched[0].html_url;
    samples.push(sample);
    for (const hit of scanSecrets(text)) {
      vulns.push({
        repo: repo.name, title: `${hit.type} committed in code`, category: "Secret in code", severity: "high",
        path: p, url: permalink(repo.fullName, sha, p, hit.line),
        question: "Was this secret ever live? Has it been rotated, and how do you keep secrets out of the repo now?",
        source: "secret-scan",
      });
    }
  }

  // Known-vulnerable dependency versions (OSV database), pinned versions only.
  const pinned = deps.filter((d) => d.version && /^[=v]?\d+(\.\d+){1,3}$/.test(d.version.replace(/^[\^~=]/, "")));
  if (pinned.length) {
    try {
      const res = await fetch("https://api.osv.dev/v1/querybatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queries: pinned.slice(0, 100).map((d) => ({
            package: { name: d.name, ecosystem: d.ecosystem === "PyPI" ? "PyPI" : d.ecosystem },
            version: d.version!.replace(/^[\^~=v]/, ""),
          })),
        }),
      });
      if (res.ok) {
        const j = (await res.json()) as { results: { vulns?: { id: string }[] }[] };
        j.results.forEach((r, i) => {
          if (!r.vulns?.length) return;
          const d = pinned[i];
          vulns.push({
            repo: repo.name, title: `${d.name} ${d.version} has ${r.vulns.length} known advisor${r.vulns.length > 1 ? "ies" : "y"}`,
            category: "Vulnerable dependency", severity: "medium", path: d.path, url: `https://osv.dev/list?q=${encodeURIComponent(d.name)}`,
            question: `How do you keep dependencies like ${d.name} up to date, and did you check whether ${r.vulns[0].id} affects this project?`,
            source: "osv",
          });
        });
      }
    } catch {
      /* OSV unavailable: skip */
    }
  }

  const facts: RepoFacts = {
    repo, sha, languages,
    totalCommits: lastPage || null,
    userCommits: mine || userCommits.length,
    userCommitShare: total ? mine / total : null,
    otherContributors: contributors.filter((c) => c.login?.toLowerCase() !== me).length,
    firstCommit,
    userCommitDates: userCommits.map((c) => c.commit.author.date),
    fileCount: tree.filter((t) => t.type === "blob").length,
    hasTests: practice.hasTests, hasCI: practice.hasCI, hasDocker: practice.hasDocker,
    ruleSkills: skillsFromDeps(deps),
    dependencies: deps.slice(0, 150),
    samples,
    treePaths: tree
      .filter((t) => t.type === "blob" && !isVendored(t.path))
      .map((t) => t.path)
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
      .slice(0, 250),
    commitLog: userCommits.slice(0, 60).map((c) => ({
      sha: c.sha, date: c.commit.author.date, url: c.html_url, message: (c.commit.message ?? "").split("\n")[0].slice(0, 120),
    })),
    releases: releasesRaw.map((r) => ({ tag: r.tag_name, name: (r.name ?? "").slice(0, 120), date: r.published_at, url: r.html_url })),
    flags: [],
    vulns,
  };
  facts.flags = integrityFlags(facts, userCommits);
  return facts;
}

function integrityFlags(f: RepoFacts, commits: GhCommit[]): Flag[] {
  const flags: Flag[] = [];
  const r = f.repo;
  const fc = f.firstCommit;
  if (fc && fc.byUser && fc.additions >= 3000 && fc.files >= 25) {
    flags.push({
      repo: r.name, kind: "bulk-first-commit", severity: "medium",
      text: `The first commit added ${fc.additions.toLocaleString("en-US")} lines across ${fc.files} files at once.`,
      question: "Where did this code start? Was it written elsewhere first, generated, or based on a template or tutorial?",
      url: fc.url,
    });
  }
  if (looksLikeTutorialName(r.name)) {
    flags.push({
      repo: r.name, kind: "tutorial-name", severity: "low",
      text: `"${r.name}" is a common tutorial or clone project name.`,
      question: "Which parts did you design yourself, beyond what the tutorial or original covered?",
      url: r.url,
    });
  }
  const readme = f.samples.find((s) => s.path === "README")?.text ?? "";
  const credit = readme.match(/\b(tutorial|course|follow(ed)? along|based on|forked from|credits? to|inspired by|udemy|freecodecamp|youtube\.com\/watch)\b/i);
  if (credit) {
    flags.push({
      repo: r.name, kind: "readme-credit", severity: "low",
      text: `The README mentions "${credit[0]}", so parts may come from an outside source.`,
      question: "What did you change or add on top of the source you followed?",
      url: r.url,
    });
  }
  if (f.userCommitShare !== null && f.userCommitShare < 0.3 && f.otherContributors > 0) {
    flags.push({
      repo: r.name, kind: "low-authorship", severity: "low",
      text: `The user made ${Math.round(f.userCommitShare * 100)}% of the commits; ${f.otherContributors} other ${f.otherContributors === 1 ? "person" : "people"} contributed.`,
      question: "Which parts of this project were yours?",
      url: `${r.url}/graphs/contributors`,
    });
  }
  // Commit-time oddities.
  const dates = commits.map((c) => ({ a: Date.parse(c.commit.author.date), c: Date.parse(c.commit.committer.date) }));
  const shifted = dates.filter((d) => Math.abs(d.c - d.a) > 30 * 86400e3).length;
  if (dates.length >= 5 && shifted / dates.length > 0.5) {
    flags.push({
      repo: r.name, kind: "rewritten-dates", severity: "medium",
      text: `${shifted} of ${dates.length} commits were committed more than 30 days after their author date, which happens with rebased, imported or back-dated history.`,
      question: "Was this history imported or rebased from somewhere else?",
      url: `${r.url}/commits`,
    });
  }
  if (dates.length >= 15) {
    const sorted = dates.map((d) => d.c).sort((a, b) => a - b);
    let maxBurst = 0;
    for (let i = 0, j = 0; i < sorted.length; i++) {
      while (sorted[i] - sorted[j] > 10 * 60e3) j++;
      maxBurst = Math.max(maxBurst, i - j + 1);
    }
    if (maxBurst >= 15) {
      flags.push({
        repo: r.name, kind: "commit-burst", severity: "low",
        text: `${maxBurst} commits were pushed within 10 minutes.`,
        question: "How was this history created? Scripted commits can inflate activity.",
        url: `${r.url}/commits`,
      });
    }
  }
  return flags;
}

// ---------- final step: merge into one report ----------

const LEVEL_SCORE: Record<Level, number> = { basic: 30, intermediate: 55, advanced: 80 };
const LEVELS: Level[] = ["basic", "intermediate", "advanced"];

function assemble(env: Env, login: string, profile: Awaited<ReturnType<typeof collectProfile>>, facts: RepoFacts[], reviews: (AiRepoReview | null)[], onlyRepo?: string, aiErrors: (string | null)[] = []): Report {
  const skills = new Map<string, SkillEntry & { aiConfirmed: boolean }>();
  const perRepo = new Map<string, Map<string, Portfolio["technologies"][number]>>();
  const touch = (name: string, category: string, level: Level, f: RepoFacts, ev: Evidence | null, ai: boolean) => {
    const key = name.trim().toLowerCase();
    const rm = perRepo.get(f.repo.name) ?? new Map<string, Portfolio["technologies"][number]>();
    perRepo.set(f.repo.name, rm);
    const rt: Portfolio["technologies"][number] = rm.get(key) ?? { name: name.trim(), category, level: ai ? level : "basic", evidence: [] };
    if (ai && LEVELS.indexOf(level) > LEVELS.indexOf(rt.level)) rt.level = level;
    if (ev && rt.evidence.length < 4 && !rt.evidence.some((e) => e.url === ev.url)) rt.evidence.push(ev);
    rm.set(key, rt);
    let s = skills.get(key);
    if (!s) {
      s = { name: name.trim(), category, level, score: 0, repos: [], firstSeen: null, lastSeen: null, evidence: [], aiConfirmed: false };
      skills.set(key, s);
    }
    if (LEVELS.indexOf(level) > LEVELS.indexOf(s.level)) s.level = level;
    if (ai) s.aiConfirmed = true;
    if (!s.repos.includes(f.repo.name)) s.repos.push(f.repo.name);
    if (!s.firstSeen || f.repo.createdAt < s.firstSeen) s.firstSeen = f.repo.createdAt;
    if (!s.lastSeen || f.repo.pushedAt > s.lastSeen) s.lastSeen = f.repo.pushedAt;
    if (ev && s.evidence.length < 8 && !s.evidence.some((e) => e.url === ev.url)) s.evidence.push(ev);
  };

  const repoReports: RepoReport[] = [];
  const vulns: Vulnerability[] = [];
  const flags: Flag[] = [];

  facts.forEach((f, i) => {
    const review = reviews[i];
    const byPath = new Map(f.samples.map((s) => [s.path, s]));
    let dropped = 0;

    // Languages by bytes (rule evidence: the repo's language breakdown).
    const langTotal = Object.values(f.languages).reduce((a, b) => a + b, 0);
    for (const [lang, bytes] of Object.entries(f.languages)) {
      if (bytes < 2000 || bytes / langTotal < 0.05) continue;
      const lvl: Level = bytes > 150_000 ? "intermediate" : "basic";
      touch(lang, "language", lvl, f, { repo: f.repo.name, path: `${Math.round((bytes / langTotal) * 100)}% of code`, url: f.repo.url, source: "rule" }, false);
    }

    if (review) {
      for (const sk of review.skills) {
        const checked: Evidence[] = [];
        for (const e of sk.evidence) {
          const file = byPath.get(e.path);
          // Evidence must point at a file we actually showed, at real lines, written by the user.
          if (!file || file.path === "README" || e.start_line < 1 || e.start_line > file.lines) continue;
          if (!file.userCommitUrl && !(f.userCommitShare !== null && f.userCommitShare >= 0.9)) continue;
          const end = Math.min(Math.max(e.end_line, e.start_line), file.lines);
          checked.push({
            repo: f.repo.name, path: e.path, startLine: e.start_line, endLine: end,
            url: permalink(f.repo.fullName, f.sha, e.path, e.start_line, end), note: e.note, commitUrl: file.userCommitUrl, source: "ai",
          });
        }
        if (!checked.length) { dropped++; continue; }
        for (const ev of checked) touch(sk.name, sk.category, sk.level, f, ev, true);
      }
      for (const v of review.vulnerabilities) {
        const file = byPath.get(v.path);
        if (!file || file.path === "README" || v.start_line < 1 || v.start_line > file.lines) { dropped++; continue; }
        vulns.push({
          repo: f.repo.name, title: v.title, category: v.category, severity: v.severity, path: v.path,
          url: permalink(f.repo.fullName, f.sha, v.path, v.start_line, Math.min(Math.max(v.end_line, v.start_line), file.lines)),
          question: v.question, source: "ai",
        });
      }
    }

    // Dependency skills: confirmed if the AI also found them, otherwise "listed only".
    for (const rs of f.ruleSkills) {
      touch(rs.name, rs.category, "basic", f, { repo: f.repo.name, path: rs.path, url: permalink(f.repo.fullName, f.sha, rs.path), note: "Listed as a dependency", source: "rule" }, false);
    }
    if (f.hasTests) touch("Automated testing", "practice", "basic", f, { repo: f.repo.name, path: "test files", url: f.repo.url, source: "rule" }, false);
    if (f.hasCI) touch("CI/CD", "practice", "basic", f, { repo: f.repo.name, path: ".github/workflows", url: `${f.repo.url}/tree/${f.sha}/.github/workflows`, source: "rule" }, false);
    if (f.hasDocker) touch("Docker", "tool", "basic", f, { repo: f.repo.name, path: "Dockerfile / compose", url: f.repo.url, source: "rule" }, false);

    vulns.push(...f.vulns);
    flags.push(...f.flags);
    repoReports.push({
      repo: f.repo,
      summary: review?.summary || null,
      languages: f.languages,
      authorship: { userCommits: f.userCommits, totalCommits: f.totalCommits, share: f.userCommitShare, otherContributors: f.otherContributors },
      practices: { tests: f.hasTests, ci: f.hasCI, docker: f.hasDocker },
      questions: review?.questions ?? [],
      unbackedClaims: review?.unbacked_claims ?? [],
      aiDropped: dropped,
      aiError: aiErrors[i] ?? null,
      portfolio: null,
    });
  });

  // Portfolio sections, with every file, line, commit and release reference resolved or dropped.
  facts.forEach((f, i) => {
    const p = reviews[i]?.portfolio;
    const rr = repoReports[i];
    const techs = [...(perRepo.get(f.repo.name)?.values() ?? [])].sort(
      (a, b) => Number(b.evidence.some((e) => e.source === "ai")) - Number(a.evidence.some((e) => e.source === "ai")) || LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level),
    );
    rr.portfolio = p ? buildPortfolio(f, p, techs) : techs.length ? emptyPortfolio(f, techs) : null;
  });

  const now = Date.now();
  const list: SkillEntry[] = [...skills.values()].map((s) => {
    let score = s.aiConfirmed || s.category === "language" || s.category === "practice" ? LEVEL_SCORE[s.level] : 15;
    score += Math.min(15, (s.repos.length - 1) * 5);
    if (s.lastSeen && now - Date.parse(s.lastSeen) < 365 * 86400e3) score += 5;
    const { aiConfirmed, ...rest } = s;
    return { ...rest, score: Math.min(100, score), level: aiConfirmed || s.category === "language" ? s.level : "basic" };
  });
  list.sort((a, b) => b.score - a.score || b.repos.length - a.repos.length);

  const notes = [
    "Only public repositories are read. Commits made under an email that is not linked to the GitHub account are not counted.",
    "Integrity flags are questions to ask, not proof of copying.",
    "Every AI-named skill links to lines in a file the user committed to; claims that did not check out were removed.",
  ];
  facts.forEach((f, i) => {
    if (aiErrors[i]) notes.push(`AI review of ${f.repo.name} did not run: ${aiErrors[i]}`);
  });
  if (facts.some((f) => f.userCommitShare === 0))
    notes.push("Some projects have no commits linked to this GitHub account, so no skill there can be credited to the user. Check that the commit email is added to the GitHub account.");

  return {
    version: 1,
    kind: onlyRepo ? "project" : "user",
    project: onlyRepo ? facts[0]?.repo.fullName ?? `${login}/${onlyRepo}` : undefined,
    login: login,
    generatedAt: new Date().toISOString(),
    aiProvider: providerLabel(env),
    profile: profile.user,
    totals: { reposOwned: profile.reposOwned, forks: profile.forks, reposAnalyzed: facts.length, mergedPrsElsewhere: profile.mergedTotal },
    skills: list.slice(0, 60),
    repos: repoReports,
    otherRepos: profile.others,
    mergedPrs: profile.mergedPrs,
    flags,
    vulnerabilities: vulns.sort((a, b) => ["high", "medium", "low"].indexOf(a.severity) - ["high", "medium", "low"].indexOf(b.severity)),
    notes,
  };
}

function resolver(f: RepoFacts) {
  const files = new Map(f.samples.map((s) => [s.path, s]));
  const tree = new Set(f.treePaths);
  const dirs = new Set(f.treePaths.flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
  const treeUrl = (p: string) => `https://github.com/${f.repo.fullName}/tree/${f.sha}/${p.split("/").map(encodeURIComponent).join("/")}`;
  return {
    /** A link to lines when we showed that file and the lines exist; to the file or folder when it exists; else null. */
    link(path: string, start = 0, end = 0): { url: string; where: string } | null {
      const clean = path.replace(/^\.?\//, "").replace(/\/$/, "");
      const s = files.get(clean);
      if (s && clean !== "README" && start >= 1 && start <= s.lines) {
        const e = Math.min(Math.max(end, start), s.lines);
        return { url: permalink(f.repo.fullName, f.sha, clean, start, e), where: `${clean}:${start}${e !== start ? `–${e}` : ""}` };
      }
      if (s || tree.has(clean)) return { url: permalink(f.repo.fullName, f.sha, clean), where: clean };
      if (dirs.has(clean)) return { url: treeUrl(clean), where: clean + "/" };
      return null;
    },
  };
}

function buildPortfolio(f: RepoFacts, p: AiPortfolio, technologies: Portfolio["technologies"]): Portfolio {
  const r = resolver(f);
  const commitBy = (ref: string) => {
    const h = ref.trim().toLowerCase();
    return h.length >= 7 ? f.commitLog.find((c) => c.sha.startsWith(h)) : undefined;
  };
  const features = p.features
    .map((x) => {
      let url: string | null = null;
      if (x.source === "commit") url = commitBy(x.ref)?.url ?? null;
      else if (x.source === "release") url = f.releases.find((rel) => rel.tag === x.ref.trim())?.url ?? null;
      else if (x.source === "code") url = r.link(x.ref)?.url ?? null;
      else url = `${f.repo.url}#readme`;
      return { name: x.name, description: x.description, source: x.source, url };
    })
    .filter((x) => x.url); // a feature we cannot point to is not published
  return {
    tagline: p.tagline,
    architecture: {
      overview: p.architecture.overview,
      components: p.architecture.components.map((c) => ({
        name: c.name, responsibility: c.responsibility,
        paths: c.paths.map((x) => r.link(x)).filter((x): x is { url: string; where: string } => !!x).map((x) => ({ path: x.where, url: x.url })),
      })),
      decisions: p.architecture.decisions.map((d) => {
        const l = r.link(d.path, d.start_line, d.end_line);
        return { decision: d.decision, reason: d.reason, tradeoff: d.tradeoff, url: l?.url ?? null, where: l?.where ?? null };
      }),
    },
    challenges: p.challenges.map((c) => {
      const l = r.link(c.path, c.start_line, c.end_line);
      return { title: c.title, explanation: c.explanation, complexity: c.complexity, url: l?.url ?? null, where: l?.where ?? null };
    }),
    features,
    documentation: {
      overview: p.documentation.overview,
      setup: p.documentation.setup,
      modules: p.documentation.modules
        .map((m) => ({ m, l: r.link(m.path) }))
        .filter((x) => x.l)
        .map(({ m, l }) => ({ path: l!.where, purpose: m.purpose, url: l!.url })),
    },
    interview: { pitch: p.interview.pitch, deepDive: p.interview.deep_dive, qa: p.interview.qa },
    technologies,
  };
}

function emptyPortfolio(f: RepoFacts, technologies: Portfolio["technologies"]): Portfolio {
  return {
    tagline: f.repo.description ?? "",
    architecture: { overview: "", components: [], decisions: [] },
    challenges: [],
    features: f.releases.map((r) => ({ name: r.name || r.tag, description: `Release ${r.tag}`, source: "release", url: r.url })),
    documentation: { overview: "", setup: [], modules: [] },
    interview: { pitch: "", deepDive: "", qa: [] },
    technologies,
  };
}
