// Local stand-in for the GitHub API, raw.githubusercontent.com and Gemini, with a
// made-up user "demo-dev". Lets you run the whole pipeline offline:
//   node scripts/mock-server.mjs            (port 8788)
//   then in .dev.vars: GITHUB_API_URL=http://localhost:8788/api  GITHUB_RAW_URL=http://localhost:8788/raw
//                      GEMINI_API_URL=http://localhost:8788/gemini  GEMINI_API_KEY=mock  GITHUB_TOKEN=mock
import http from "node:http";

const SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const now = Date.now();
const iso = (daysAgo) => new Date(now - daysAgo * 86400e3).toISOString();

const FILES = {
  "task-api": {
    "package.json": JSON.stringify({ dependencies: { express: "4.17.1", jsonwebtoken: "8.5.1", pg: "8.11.0" }, devDependencies: { jest: "29.7.0" } }, null, 2),
    "src/server.js": Array.from({ length: 40 }, (_, i) => i === 9 ? "app.get('/tasks', async (req, res) => {" : i === 10 ? "  const rows = await db.query(`SELECT * FROM tasks WHERE owner = '${req.query.owner}'`);" : i === 20 ? "function requireAuth(req, res, next) { const t = req.headers.authorization; jwt.verify(t, process.env.SECRET); next(); }" : `// line ${i + 1} of server logic padding padding padding padding`).join("\n"),
    "src/tasks/service.js": Array.from({ length: 60 }, (_, i) => `export const step${i} = (task) => ({ ...task, step: ${i} }); // service code`).join("\n"),
    "src/config.js": "export const config = {\n  dbUrl: 'postgres://admin:hunter2pass@db.example.com:5432/tasks',\n  port: 3000,\n};\n" + "// padding\n".repeat(60),
    "tests/tasks.test.js": "test('x', () => expect(1).toBe(1));\n".repeat(20),
    ".github/workflows/ci.yml": "on: push\n",
  },
  "netflix-clone": {
    "package.json": JSON.stringify({ dependencies: { react: "18.2.0", "react-dom": "18.2.0", firebase: "9.0.0" } }),
    "src/App.jsx": Array.from({ length: 50 }, (_, i) => `const Row${i} = ({ movies }) => movies.map((m) => <img key={m.id} src={m.poster} />);`).join("\n"),
    "src/components/Banner.jsx": Array.from({ length: 30 }, (_, i) => `export function Banner${i}() { return <header className="banner">{${i}}</header>; }`).join("\n"),
  },
  "ml-notes": {
    "requirements.txt": "pandas==2.2.0\nscikit-learn==1.4.0\nmatplotlib==3.8.0\n",
    "src/train.py": Array.from({ length: 45 }, (_, i) => i === 5 ? "model = RandomForestClassifier(n_estimators=200).fit(X_train, y_train)" : `df_${i} = df.groupby('col${i}').agg({'value': 'mean'})  # feature engineering`).join("\n"),
  },
};

const REPOS = [
  { name: "task-api", language: "JavaScript", size: 420, stars: 12, created: 400, pushed: 10, desc: "REST API for tasks with auth", readme: "# Task API\nA REST API with JWT auth, rate limiting and caching with Redis." },
  { name: "netflix-clone", language: "JavaScript", size: 5200, stars: 3, created: 700, pushed: 650, desc: "Netflix clone", readme: "# Netflix clone\nBuilt following a YouTube tutorial by a well-known channel." },
  { name: "ml-notes", language: "Python", size: 90, stars: 0, created: 200, pushed: 30, desc: "ML experiments", readme: "# ML notes" },
  { name: "dotfiles", language: "Shell", size: 10, stars: 0, created: 900, pushed: 300, desc: null, readme: "" },
];

const repo = (r) => ({
  name: r.name, full_name: `demo-dev/${r.name}`, html_url: `https://github.com/demo-dev/${r.name}`, description: r.desc, fork: false,
  stargazers_count: r.stars, language: r.language, size: r.size, created_at: iso(r.created), pushed_at: iso(r.pushed),
  default_branch: "main", license: null, archived: false,
});

const tree = (name) => Object.entries(FILES[name] ?? {}).map(([path, text]) => ({ path, type: "blob", size: text.length }));

const MESSAGES = ["Add task CRUD endpoints", "Add JWT auth middleware", "Paginate task list", "Fix due-date timezone bug", "Add tests for service layer", "Set up CI"];
const commit = (sha, daysAgo, user = "demo-dev", shift = 0) => ({
  sha, html_url: `https://github.com/demo-dev/x/commit/${sha}`,
  commit: { author: { date: iso(daysAgo + shift), email: "d@example.com" }, committer: { date: iso(daysAgo) }, message: MESSAGES[parseInt(sha.replace(/\D/g, "") || "0") % MESSAGES.length] },
  author: { login: user },
});

function gemini(prompt) {
  const isTask = prompt.includes("demo-dev/task-api");
  const review = isTask
    ? {
        summary: "A REST API for managing tasks, built with Express and PostgreSQL. Routes use JWT middleware for auth.",
        skills: [
          { name: "Express", category: "framework", level: "intermediate", evidence: [{ path: "src/server.js", start_line: 10, end_line: 11, note: "Route handler with async DB access" }] },
          { name: "JWT authentication", category: "concept", level: "basic", evidence: [{ path: "src/server.js", start_line: 21, end_line: 21, note: "Auth middleware" }] },
          { name: "Kubernetes", category: "tool", level: "advanced", evidence: [{ path: "deploy/k8s.yaml", start_line: 1, end_line: 5, note: "Made-up file" }] },
        ],
        vulnerabilities: [
          { title: "SQL built from query string", category: "SQL injection", severity: "high", path: "src/server.js", start_line: 11, end_line: 11, question: "How would you stop user input from changing this query?" },
          { title: "JWT verify result ignored", category: "Broken authentication", severity: "medium", path: "src/server.js", start_line: 21, end_line: 21, question: "What happens when the token is invalid?" },
        ],
        questions: ["Why did you choose raw SQL over an ORM?", "How does auth fail when the token is missing?", "How is the service layer tested?"],
        unbacked_claims: ["README mentions rate limiting and Redis caching, which do not appear in the code shown."],
        portfolio: {
          tagline: "A REST API for personal task management with JWT auth.",
          architecture: {
            overview: "An Express server exposes REST routes that call a service layer, which talks to PostgreSQL through the pg driver.\n\nAuth is a single middleware that verifies a JWT on protected routes.",
            components: [
              { name: "HTTP layer", responsibility: "Routes and middleware", paths: ["src/server.js"] },
              { name: "Service layer", responsibility: "Task business rules", paths: ["src/tasks", "src/made-up.js"] },
            ],
            decisions: [
              { decision: "Raw SQL instead of an ORM", reason: "Keeps queries visible and dependencies small.", tradeoff: "Manual escaping; one query is injectable.", path: "src/server.js", start_line: 11, end_line: 11 },
              { decision: "Pure functions in the service layer", reason: "Easy to unit test.", tradeoff: "More boilerplate.", path: "src/tasks/service.js", start_line: 1, end_line: 10 },
            ],
          },
          challenges: [
            { title: "Stateless auth across routes", explanation: "Verifies tokens per request without server sessions.", complexity: "medium", path: "src/server.js", start_line: 21, end_line: 21 },
            { title: "Distributed locking", explanation: "Made-up challenge with a bad path.", complexity: "high", path: "src/lock.js", start_line: 3, end_line: 9 },
          ],
          features: [
            { name: "Task CRUD API", description: "Create, read, update and delete tasks.", source: "commit", ref: "c0000000" },
            { name: "JWT login", description: "Token-based auth for protected routes.", source: "commit", ref: "c0000001" },
            { name: "Version 1.0", description: "First stable release.", source: "release", ref: "v1.0.0" },
            { name: "Realtime sync", description: "Not real.", source: "commit", ref: "deadbeef" },
          ],
          documentation: { overview: "Task API serves a JSON REST interface for tasks.", setup: ["npm install", "export DATABASE_URL=...", "npm start"], modules: [{ path: "src/server.js", purpose: "Express app and routes" }, { path: "src/tasks", purpose: "Service layer" }, { path: "src/nope", purpose: "missing" }] },
          interview: { pitch: "I built a task API in Express and Postgres with JWT auth. I kept the service layer pure so it is easy to test.", deep_dive: "Requests hit Express routes, pass the auth middleware, then call pure service functions.\n\nPersistence is raw SQL through pg.", qa: [{ question: "How would you fix the SQL injection on the tasks route?", answer: "Use parameterized queries ($1) via pg, and validate the owner param." }, { question: "Why JWT over sessions?", answer: "Stateless scaling; the trade-off is revocation, which needs a deny list or short expiry." }] },
        },
      }
    : {
        summary: "A small project. Code is straightforward.",
        skills: [{ name: prompt.includes("ml-notes") ? "scikit-learn" : "React", category: "library", level: "basic", evidence: [{ path: prompt.includes("ml-notes") ? "src/train.py" : "src/App.jsx", start_line: 6, end_line: 6, note: "Basic usage" }] }],
        vulnerabilities: [],
        questions: ["What would you change if you rebuilt this today?"],
        unbacked_claims: [],
        portfolio: { tagline: "A small project.", architecture: { overview: "Single-file app.", components: [], decisions: [] }, challenges: [], features: [], documentation: { overview: "", setup: [], modules: [] }, interview: { pitch: "A short pitch.", deep_dive: "", qa: [] } },
      };
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(review) }] } }] };
}

http
  .createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (p.startsWith("/gemini/")) {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => send(200, gemini(b)));
      return;
    }
    let m;
    if ((m = p.match(/^\/raw\/demo-dev\/([^/]+)\/[^/]+\/(.+)$/))) {
      const t = FILES[m[1]]?.[decodeURIComponent(m[2])];
      return t ? send(200, t) : send(404, "nope");
    }
    if (p === "/api/users/demo-dev")
      return send(200, { login: "demo-dev", name: "Demo Developer", avatar_url: "https://avatars.githubusercontent.com/u/583231", html_url: "https://github.com/demo-dev", bio: "Builds things", created_at: iso(1000), public_repos: 4, followers: 7, type: "User" });
    if (p === "/api/users/demo-dev/repos") return send(200, REPOS.map(repo));
    if (p.startsWith("/api/users/")) return send(404, { message: "Not Found" });
    if (p === "/api/search/issues")
      return send(200, { total_count: 2, items: [{ title: "Fix date parsing in timezone edge case", html_url: "https://github.com/someorg/somelib/pull/42", repository_url: "https://api.github.com/repos/someorg/somelib", pull_request: { merged_at: iso(40) } }, { title: "Add Hindi translation", html_url: "https://github.com/other/docs/pull/7", repository_url: "https://api.github.com/repos/other/docs", pull_request: { merged_at: iso(90) } }] });
    if ((m = p.match(/^\/api\/repos\/demo-dev\/([^/]+)(\/.*)?$/))) {
      const name = m[1];
      const rest = m[2] || "";
      const r = REPOS.find((x) => x.name === name);
      if (!r) return send(404, { message: "Not Found" });
      if (rest === "") return send(200, { ...repo(r), private: false });
      if (rest === "/commits/main") return send(200, commit(SHA, r.pushed));
      if (rest === "/languages") return send(200, r.language === "Python" ? { Python: 9000 } : { JavaScript: 180000, CSS: 12000, HTML: 3000 });
      if (rest === "/contributors") return send(200, name === "ml-notes" ? [{ login: "someone-else", contributions: 30 }, { login: "demo-dev", contributions: 5 }] : [{ login: "demo-dev", contributions: name === "netflix-clone" ? 3 : 48 }]);
      if (rest.startsWith("/commits/")) return send(200, { ...commit(rest.slice(9), r.created), stats: { additions: name === "netflix-clone" ? 14800 : 120 }, files: Array(name === "netflix-clone" ? 60 : 4).fill({}) });
      if (rest === "/commits" || rest.startsWith("/commits?")) {
        if (u.searchParams.get("path")) return send(200, name === "ml-notes" ? [] : [commit("f00d" + name, 20)]);
        if (u.searchParams.get("author")) {
          const n = name === "netflix-clone" ? 3 : name === "ml-notes" ? 5 : 30;
          return send(200, Array.from({ length: n }, (_, i) => commit(`c${String(i).padStart(7, "0")}abcdef`, r.pushed + i * 3, "demo-dev", name === "ml-notes" ? 60 : 0)));
        }
        const total = name === "netflix-clone" ? 3 : 48;
        if (u.searchParams.get("page")) return send(200, [commit("first" + name, r.created)]);
        return send(200, [commit(SHA, r.pushed)], { Link: `<http://x/commits?per_page=1&page=2>; rel="next", <http://x/commits?per_page=1&page=${total}>; rel="last"` });
      }
      if (rest.startsWith("/releases")) return send(200, name === "task-api" ? [{ tag_name: "v1.0.0", name: "First stable", published_at: iso(30), html_url: "https://github.com/demo-dev/task-api/releases/tag/v1.0.0" }] : []);
      if (rest.startsWith("/git/trees/")) return send(200, { tree: tree(name), truncated: false });
      if (rest === "/readme") return r.readme ? send(200, { content: Buffer.from(r.readme).toString("base64"), encoding: "base64" }) : send(404, {});
    }
    send(404, { message: "mock: not handled " + p });
  })
  .listen(8788, () => console.log("mock on :8788"));
