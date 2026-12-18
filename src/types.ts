import type { Workflow } from "@cloudflare/workers-types";

export interface Env {
  ASSETS: Fetcher;
  ANALYZE: Workflow;
  REPORTS: KVNamespace;
  AI_PROVIDER?: string;
  GEMINI_MODEL?: string;
  CLAUDE_MODEL?: string;
  MAX_REPOS?: string;
  CACHE_HOURS?: string;
  // Optional overrides (GitHub Enterprise, or the local mock server in scripts/).
  GITHUB_API_URL?: string;
  GITHUB_RAW_URL?: string;
  GEMINI_API_URL?: string;
  // Secrets (wrangler secret put / .dev.vars). Never sent to the browser.
  GITHUB_TOKEN?: string;
  GEMINI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
}

export type Level = "basic" | "intermediate" | "advanced";
export type Severity = "low" | "medium" | "high";

export interface Evidence {
  repo: string;
  path: string;
  startLine?: number;
  endLine?: number;
  url: string; // permalink pinned to a commit
  note?: string;
  commitUrl?: string; // a commit by the user that touched this file
  source: "ai" | "rule";
}

export interface RepoSummary {
  name: string;
  fullName: string;
  url: string;
  description: string | null;
  fork: boolean;
  stars: number;
  language: string | null;
  sizeKb: number;
  createdAt: string;
  pushedAt: string;
  defaultBranch: string;
  license: string | null;
}

export interface Flag {
  repo: string;
  kind: string;
  severity: Severity;
  text: string;
  question: string;
  url?: string;
}

export interface Vulnerability {
  repo: string;
  title: string;
  category: string;
  severity: Severity;
  path?: string;
  url?: string;
  question: string;
  source: "ai" | "secret-scan" | "osv";
}

export interface FileSample {
  path: string;
  size: number;
  text: string;
  lines: number;
  userCommitUrl?: string; // set when the user has a commit touching this file
}

export interface RepoFacts {
  repo: RepoSummary;
  sha: string;
  languages: Record<string, number>;
  totalCommits: number | null;
  userCommits: number;
  userCommitShare: number | null; // 0..1 of commits by the user (contributors API)
  otherContributors: number;
  firstCommit?: { sha: string; date: string; additions: number; files: number; url: string; byUser: boolean };
  userCommitDates: string[]; // ISO dates of the user's commits (up to 100)
  fileCount: number;
  hasTests: boolean;
  hasCI: boolean;
  hasDocker: boolean;
  ruleSkills: { name: string; category: string; path: string }[];
  dependencies: { ecosystem: string; name: string; version?: string; path: string }[];
  samples: FileSample[];
  treePaths: string[];
  commitLog: { sha: string; message: string; date: string; url: string }[];
  releases: { tag: string; name: string; date: string; url: string }[];
  flags: Flag[];
  vulns: Vulnerability[];
}

export interface AiSkill {
  name: string;
  category: string;
  level: Level;
  evidence: { path: string; start_line: number; end_line: number; note: string }[];
}

export interface AiRepoReview {
  summary: string;
  skills: AiSkill[];
  vulnerabilities: {
    title: string;
    category: string;
    severity: Severity;
    path: string;
    start_line: number;
    end_line: number;
    question: string;
  }[];
  questions: string[];
  unbacked_claims: string[];
  portfolio: AiPortfolio | null;
}

export interface AiPortfolio {
  tagline: string;
  architecture: {
    overview: string;
    components: { name: string; responsibility: string; paths: string[] }[];
    decisions: { decision: string; reason: string; tradeoff: string; path: string; start_line: number; end_line: number }[];
  };
  challenges: { title: string; explanation: string; complexity: Severity; path: string; start_line: number; end_line: number }[];
  features: { name: string; description: string; source: "commit" | "readme" | "code" | "release"; ref: string }[];
  documentation: { overview: string; setup: string[]; modules: { path: string; purpose: string }[] };
  interview: { pitch: string; deep_dive: string; qa: { question: string; answer: string }[] };
}

/** Portfolio sections as published: every reference resolved to a link, or left without one. */
export interface Portfolio {
  tagline: string;
  architecture: {
    overview: string;
    components: { name: string; responsibility: string; paths: { path: string; url: string }[] }[];
    decisions: { decision: string; reason: string; tradeoff: string; url: string | null; where: string | null }[];
  };
  challenges: { title: string; explanation: string; complexity: Severity; url: string | null; where: string | null }[];
  features: { name: string; description: string; source: string; url: string | null }[];
  documentation: { overview: string; setup: string[]; modules: { path: string; purpose: string; url: string }[] };
  interview: { pitch: string; deepDive: string; qa: { question: string; answer: string }[] };
  technologies: { name: string; category: string; level: Level; evidence: Evidence[] }[];
}

export interface RepoReport {
  repo: RepoSummary;
  summary: string | null;
  languages: Record<string, number>;
  authorship: {
    userCommits: number;
    totalCommits: number | null;
    share: number | null;
    otherContributors: number;
  };
  practices: { tests: boolean; ci: boolean; docker: boolean };
  questions: string[];
  unbackedClaims: string[];
  aiDropped: number; // AI claims removed because their evidence did not check out
  aiError: string | null; // why the AI review did not run, if it didn't
  portfolio: Portfolio | null;
}

export interface SkillEntry {
  name: string;
  category: string;
  level: Level;
  score: number; // 0..100
  repos: string[];
  firstSeen: string | null;
  lastSeen: string | null;
  evidence: Evidence[];
}

export interface Report {
  version: 1;
  kind: "user" | "project";
  login: string;
  project?: string; // owner/repo for project pages
  generatedAt: string;
  aiProvider: string;
  profile: {
    name: string | null;
    avatarUrl: string;
    htmlUrl: string;
    bio: string | null;
    createdAt: string;
    publicRepos: number;
    followers: number;
  };
  totals: {
    reposOwned: number;
    forks: number;
    reposAnalyzed: number;
    mergedPrsElsewhere: number;
  };
  skills: SkillEntry[];
  repos: RepoReport[];
  otherRepos: { name: string; url: string; fork: boolean; language: string | null; pushedAt: string }[];
  mergedPrs: { title: string; url: string; repo: string; mergedAt: string | null }[];
  flags: Flag[];
  vulnerabilities: Vulnerability[];
  notes: string[];
}
