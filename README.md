# SkillProof

Type a GitHub username, get a shareable report: the skills the person's own code shows, each linked to the exact lines and the commit behind it, how much of each project they wrote, integrity flags worth asking about, a security review, and interview questions.

Two kinds of page: `/u/<login>` for a whole GitHub user, and `/p/<owner>/<repo>` for one project (reused from the user's report when it already exists). One page serves both candidates and hirers:

- **Per project**: technologies actually used (proven in code vs only listed), architecture and design decisions, complexity and engineering challenges, features shipped, project documentation, and interview prep (a 30-second pitch, a deep dive, likely questions with what a strong answer covers).
- **Verification**: authorship share, README claims the code doesn't back up, integrity flags, the security review, and questions only the author could answer well.

Every file, line, commit and release the AI cites is checked before it is published; links that don't resolve are removed and features with no evidence are dropped.

Runs entirely on the Cloudflare free tier: Workers + Workflows + KV + static assets.

## How it works

```
browser ──> Worker (/api/*)  ──creates──> Workflow instance (one per report)
   ▲            │                            ├─ profile: user, repos, merged PRs elsewhere
   │            │                            ├─ repo <name> (x MAX_REPOS): languages, contributors,
   │            │                            │   first commit, tree, README, dependency files,
   │            │                            │   key source files, secret scan, OSV lookup
   │            │                            ├─ ai <name>: Gemini or Claude reviews the files
   │            │                            └─ save: checks every AI claim, merges, writes KV
   └── /u/<login> reads the cached report from KV
```

- **Rules first**: dependency files and file types give candidate skills and pick which files the AI reads.
- **AI second**: the model names skills with line ranges, security issues and interview questions.
- **Then a check**: an AI skill is kept only if its lines exist in a file we showed it **and** the user has a commit touching that file (or wrote 90%+ of the repo). Everything else is dropped and counted.
- Each Workflow step stays under the free plan's 50 outside requests and retries on GitHub/AI rate limits. If the AI quota runs out the report still builds from rules.

## Keys and secrets

Keys live only as **Worker secrets**. They are never in the repo, never in `wrangler.jsonc`, and never sent to the browser.

| Secret | What for | Where to get it |
|---|---|---|
| `GITHUB_TOKEN` | Read public GitHub data (5,000 requests/hour instead of 60) | GitHub → Settings → Developer settings → Fine-grained token, **public repositories, read-only**, no extra permissions |
| `GEMINI_API_KEY` | AI review (free tier) | Google AI Studio → Get API key |
| `ANTHROPIC_API_KEY` | AI review with Claude (optional, later) | console.anthropic.com → API keys |

Set them once per deployment (you'll be prompted to paste the value; it isn't echoed or stored in shell history):

```
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put GEMINI_API_KEY
```

For local dev, copy `.dev.vars.example` to `.dev.vars` (gitignored) and fill it in.

Switch AI provider in `wrangler.jsonc` → `vars.AI_PROVIDER`: `"gemini"`, `"claude"` or `"none"`.
Note: on Gemini's free tier Google may use prompts to improve its products. The code sent is public GitHub code, but keep that in mind.

## Deploy (about 5 minutes)

```
npm install
npx wrangler login
npx wrangler kv namespace create REPORTS      # paste the printed id into wrangler.jsonc
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

Wrangler prints the URL, e.g. `https://skillproof.<your-subdomain>.workers.dev`. A report lives at `/u/<github-username>`.

## Run locally

```
npm install
cp .dev.vars.example .dev.vars    # fill in keys
npm run dev                       # http://localhost:8787
```

Offline, with a made-up user and no keys at all:

```
node scripts/mock-server.mjs      # port 8788
# .dev.vars:
# GITHUB_TOKEN=mock
# GEMINI_API_KEY=mock
# GITHUB_API_URL=http://localhost:8788/api
# GITHUB_RAW_URL=http://localhost:8788/raw
# GEMINI_API_URL=http://localhost:8788/gemini
npm run dev                       # open http://localhost:8787/u/demo-dev
```

## Settings (`wrangler.jsonc` → `vars`)

| Var | Default | Meaning |
|---|---|---|
| `AI_PROVIDER` | `gemini` | `gemini`, `claude` or `none` |
| `GEMINI_MODEL` | `gemini-flash-latest` | Any Gemini model your key can use |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Any Claude model id |
| `MAX_REPOS` | `6` | Repos read in depth per report (1 AI call each) |
| `CACHE_HOURS` | `24` | A report is reused this long before it can be rebuilt |

## Free-tier budget

- Workers: 100,000 requests/day. KV: 1,000 writes/day, and each report uses 2, so about 500 new reports a day.
- Gemini free tier: limited requests per minute and per day (see Google AI Studio). Each report makes up to `MAX_REPOS` calls.
- GitHub: about 30 requests per repo read, so a 6-repo report uses ~200 of the token's 5,000/hour.

## Known limits (v1)

- Public repos only. Commits under an email not linked to the account aren't counted.
- No copy detection against other repos yet (GitHub code search is planned).
- Semgrep isn't run (it can't run on Workers); the AI review, secret patterns and OSV cover v1.
- Anyone can trigger a report for any username. Cached reports limit repeat cost; add Cloudflare rate limiting rules if it gets abused.

## Troubleshooting

- Open `/api/health` on your deployment. It checks the GitHub token and makes one tiny AI call, and shows the exact error if either fails (keys are never shown).
- If a report says the AI review didn't run, the reason is shown on the page. Use **Try again** to rebuild it straight away.
- Live logs: `npx wrangler tail`.
- A project shows 0% authorship when its commits use an email that isn't added to the GitHub account (GitHub → Settings → Emails). Skills there can't be credited to the user.
