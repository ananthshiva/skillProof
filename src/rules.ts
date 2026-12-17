// Fast, rule-based pass. It finds candidate skills from dependency files and file
// types, and picks which files the AI should read. The AI makes the final call.

// Dependency name (lowercase) -> [skill, category]. Prefix match when the key ends with "*".
const DEP_SKILLS: Record<string, [string, string]> = {
  // JavaScript / TypeScript
  react: ["React", "framework"], "react-dom": ["React", "framework"], next: ["Next.js", "framework"],
  vue: ["Vue", "framework"], nuxt: ["Nuxt", "framework"], svelte: ["Svelte", "framework"],
  "@sveltejs/kit": ["SvelteKit", "framework"], "@angular/core": ["Angular", "framework"],
  "solid-js": ["SolidJS", "framework"], astro: ["Astro", "framework"], "react-native": ["React Native", "framework"],
  expo: ["Expo", "framework"], electron: ["Electron", "framework"],
  express: ["Express", "framework"], fastify: ["Fastify", "framework"], koa: ["Koa", "framework"],
  "@nestjs/core": ["NestJS", "framework"], hono: ["Hono", "framework"],
  redux: ["Redux", "library"], "@reduxjs/toolkit": ["Redux", "library"], zustand: ["Zustand", "library"],
  "@tanstack/react-query": ["TanStack Query", "library"], graphql: ["GraphQL", "concept"],
  "@apollo/client": ["Apollo GraphQL", "library"], "@apollo/server": ["Apollo GraphQL", "library"],
  "socket.io": ["WebSockets", "concept"], ws: ["WebSockets", "concept"],
  tailwindcss: ["Tailwind CSS", "library"], "styled-components": ["styled-components", "library"],
  "@mui/material": ["Material UI", "library"], "chakra-ui": ["Chakra UI", "library"],
  prisma: ["Prisma", "library"], "@prisma/client": ["Prisma", "library"], mongoose: ["MongoDB", "database"],
  mongodb: ["MongoDB", "database"], pg: ["PostgreSQL", "database"], mysql2: ["MySQL", "database"],
  sequelize: ["Sequelize", "library"], typeorm: ["TypeORM", "library"], "drizzle-orm": ["Drizzle ORM", "library"],
  redis: ["Redis", "database"], ioredis: ["Redis", "database"], firebase: ["Firebase", "cloud"],
  "@supabase/supabase-js": ["Supabase", "cloud"], "aws-sdk": ["AWS", "cloud"], "@aws-sdk/*": ["AWS", "cloud"],
  jest: ["Jest", "testing"], vitest: ["Vitest", "testing"], mocha: ["Mocha", "testing"],
  "@playwright/test": ["Playwright", "testing"], cypress: ["Cypress", "testing"],
  "@testing-library/react": ["React Testing Library", "testing"],
  typescript: ["TypeScript", "language"], webpack: ["Webpack", "tool"], vite: ["Vite", "tool"],
  jsonwebtoken: ["JWT authentication", "concept"], passport: ["Passport auth", "library"], "next-auth": ["NextAuth", "library"],
  stripe: ["Stripe payments", "library"], "three": ["Three.js", "library"], d3: ["D3", "library"],
  "chart.js": ["Chart.js", "library"], openai: ["LLM APIs", "concept"], "@anthropic-ai/sdk": ["LLM APIs", "concept"],
  "@google/genai": ["LLM APIs", "concept"], langchain: ["LangChain", "library"], zod: ["Zod", "library"],
  // Python
  django: ["Django", "framework"], flask: ["Flask", "framework"], fastapi: ["FastAPI", "framework"],
  streamlit: ["Streamlit", "framework"], numpy: ["NumPy", "library"], pandas: ["pandas", "library"],
  "scikit-learn": ["scikit-learn", "library"], sklearn: ["scikit-learn", "library"], torch: ["PyTorch", "library"],
  tensorflow: ["TensorFlow", "library"], keras: ["Keras", "library"], transformers: ["Hugging Face Transformers", "library"],
  matplotlib: ["Matplotlib", "library"], seaborn: ["Seaborn", "library"], opencv: ["OpenCV", "library"],
  "opencv-python": ["OpenCV", "library"], sqlalchemy: ["SQLAlchemy", "library"], celery: ["Celery", "library"],
  pytest: ["pytest", "testing"], requests: ["HTTP clients", "concept"], beautifulsoup4: ["Web scraping", "concept"],
  scrapy: ["Web scraping", "concept"], selenium: ["Selenium", "testing"], pydantic: ["Pydantic", "library"],
  "psycopg2": ["PostgreSQL", "database"], "psycopg2-binary": ["PostgreSQL", "database"], boto3: ["AWS", "cloud"],
  // Java / Kotlin
  "org.springframework.boot": ["Spring Boot", "framework"], "org.springframework": ["Spring", "framework"],
  "org.hibernate": ["Hibernate", "library"], junit: ["JUnit", "testing"], "org.junit.jupiter": ["JUnit", "testing"],
  "io.ktor": ["Ktor", "framework"], "androidx.*": ["Android", "framework"],
  // Go
  "github.com/gin-gonic/gin": ["Gin", "framework"], "github.com/labstack/echo": ["Echo", "framework"],
  "github.com/gofiber/fiber": ["Fiber", "framework"], "gorm.io/gorm": ["GORM", "library"],
  "google.golang.org/grpc": ["gRPC", "concept"],
  // Rust
  tokio: ["Tokio (async Rust)", "library"], actix: ["Actix", "framework"], "actix-web": ["Actix", "framework"],
  axum: ["Axum", "framework"], serde: ["Serde", "library"], diesel: ["Diesel", "library"],
  // Ruby / PHP
  rails: ["Ruby on Rails", "framework"], sinatra: ["Sinatra", "framework"], rspec: ["RSpec", "testing"],
  "laravel/framework": ["Laravel", "framework"], "symfony/*": ["Symfony", "framework"],
};

const LANG_BY_EXT: Record<string, string> = {
  ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", py: "Python",
  java: "Java", kt: "Kotlin", go: "Go", rs: "Rust", rb: "Ruby", php: "PHP", cs: "C#", cpp: "C++", cc: "C++",
  c: "C", h: "C", swift: "Swift", dart: "Dart", scala: "Scala", sql: "SQL", sol: "Solidity", ex: "Elixir",
  vue: "Vue", svelte: "Svelte", ipynb: "Python",
};

const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|out|target|\.next|\.nuxt|coverage|__pycache__|venv|\.venv|env|site-packages|bower_components|public\/assets|static\/vendor|third_party|external|deps|Pods|\.git)(\/|$)/i;
const SKIP_FILE = /(\.min\.(js|css)$|\.map$|\.lock$|lock\.json$|-lock\.yaml$|\.pb\.go$|_pb2\.py$|\.generated\.|\.d\.ts$)/i;

export const MANIFESTS = /(^|\/)(package\.json|requirements\.txt|pyproject\.toml|Pipfile|pom\.xml|build\.gradle(\.kts)?|go\.mod|Cargo\.toml|Gemfile|composer\.json)$/;

export interface TreeEntry { path: string; type: string; size?: number }

export function isVendored(path: string) {
  return SKIP_DIR.test(path) || SKIP_FILE.test(path);
}

export function practiceSignals(tree: TreeEntry[]) {
  const paths = tree.map((t) => t.path);
  return {
    hasTests: paths.some((p) => /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.go$/i.test(p) && !isVendored(p)),
    hasCI: paths.some((p) => /^\.github\/workflows\/.+\.ya?ml$|^\.gitlab-ci\.yml$|^\.circleci\//.test(p)),
    hasDocker: paths.some((p) => /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/.test(p)),
    hasTerraform: paths.some((p) => /\.tf$/.test(p)),
    hasK8s: paths.some((p) => /(^|\/)(k8s|kubernetes|helm)\//i.test(p)),
  };
}

/** Choose the manifests and the most telling source files for the AI to read. */
export function pickFiles(tree: TreeEntry[], maxFiles = 8, maxBytes = 90_000): { manifests: string[]; sources: string[] } {
  const blobs = tree.filter((t) => t.type === "blob" && !isVendored(t.path));
  const manifests = blobs
    .filter((t) => MANIFESTS.test(t.path) && t.path.split("/").length <= 3)
    .slice(0, 6)
    .map((t) => t.path);
  const scored = blobs
    .filter((t) => {
      const ext = t.path.split(".").pop()!.toLowerCase();
      return LANG_BY_EXT[ext] && ext !== "ipynb" && (t.size ?? 0) > 400 && (t.size ?? 0) < 30_000;
    })
    .map((t) => {
      const p = t.path.toLowerCase();
      let s = Math.min(t.size ?? 0, 12_000) / 1000; // bigger files show more, up to a point
      if (/(^|\/)(src|app|lib|server|api|core|pkg|internal|cmd|components|services|routes|controllers|models)\//.test(p)) s += 4;
      if (/(test|spec|mock|fixture|example|demo|sample|migration|config|setup)/.test(p)) s -= 4;
      if (/(index|main|app|server)\.[a-z]+$/.test(p)) s += 1;
      s -= p.split("/").length * 0.3;
      return { path: t.path, size: t.size ?? 0, s };
    })
    .sort((a, b) => b.s - a.s);
  const sources: string[] = [];
  let bytes = 0;
  const dirs = new Map<string, number>();
  for (const f of scored) {
    if (sources.length >= maxFiles) break;
    const dir = f.path.split("/").slice(0, -1).join("/");
    if ((dirs.get(dir) ?? 0) >= 3) continue; // spread picks across folders
    if (bytes + f.size > maxBytes) continue;
    sources.push(f.path);
    bytes += f.size;
    dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
  }
  return { manifests, sources };
}

export interface Dep { ecosystem: string; name: string; version?: string; path: string }

/** Parse the common dependency files. Unknown formats are skipped quietly. */
export function parseManifest(path: string, text: string): Dep[] {
  const file = path.split("/").pop()!;
  const out: Dep[] = [];
  const add = (ecosystem: string, name: string, version?: string) =>
    name && out.push({ ecosystem, name: name.trim(), version: version?.trim(), path });
  try {
    if (file === "package.json") {
      const j = JSON.parse(text);
      for (const k of ["dependencies", "devDependencies"]) for (const [n, v] of Object.entries(j[k] ?? {})) add("npm", n, String(v));
    } else if (file === "requirements.txt") {
      for (const line of text.split("\n")) {
        const m = line.trim().match(/^([A-Za-z0-9_.\-\[\]]+)\s*(?:==\s*([\w.]+))?/);
        if (m && !line.trim().startsWith("#") && !line.trim().startsWith("-")) add("PyPI", m[1].replace(/\[.*\]/, ""), m[2]);
      }
    } else if (file === "pyproject.toml" || file === "Pipfile") {
      // PEP 621: dependencies = ["name>=1.0", ...]
      for (const arr of text.matchAll(/dependencies\s*=\s*\[([\s\S]*?)\]/g))
        for (const m of arr[1].matchAll(/"([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?\s*(?:==\s*([\w.]+))?[^"]*"/g)) add("PyPI", m[1], m[2]);
      // Poetry / Pipfile sections: name = "version"
      for (const sec of text.split(/^\[/m).filter((s) => /^(packages|dev-packages|tool\.poetry\.(dev-)?dependencies|tool\.poetry\.group\.[\w-]+\.dependencies)\]/.test(s)))
        for (const m of sec.matchAll(/^([A-Za-z0-9_.\-]+)\s*=\s*(?:"[\^~=<>]*([\d.]+)?[^"]*"|\{)/gm)) if (m[1] !== "python") add("PyPI", m[1], m[2]);
    } else if (file === "go.mod") {
      for (const m of text.matchAll(/^\s*(?:require\s+)?([a-z0-9.\-]+\.[a-z]+\/[^\s]+)\s+(v[\w.\-+]+)/gm)) add("Go", m[1], m[2]);
    } else if (file === "Cargo.toml") {
      const deps = text.split(/^\[/m).filter((s) => /^(dev-)?dependencies\]/.test(s)).join("\n");
      for (const m of deps.matchAll(/^([a-zA-Z0-9_\-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")?/gm)) add("crates.io", m[1], m[2] ?? m[3]);
    } else if (file === "Gemfile") {
      for (const m of text.matchAll(/^\s*gem\s+['"]([^'"]+)['"](?:\s*,\s*['"][~>=\s]*([\d.]+)['"])?/gm)) add("RubyGems", m[1], m[2]);
    } else if (file === "composer.json") {
      const j = JSON.parse(text);
      for (const k of ["require", "require-dev"]) for (const [n, v] of Object.entries(j[k] ?? {})) if (n.includes("/")) add("Packagist", n, String(v));
    } else if (file === "pom.xml") {
      for (const m of text.matchAll(/<groupId>([^<]+)<\/groupId>\s*<artifactId>([^<]+)<\/artifactId>(?:\s*<version>([^<$]+)<\/version>)?/g)) add("Maven", `${m[1]}:${m[2]}`, m[3]);
    } else if (file.startsWith("build.gradle")) {
      for (const m of text.matchAll(/['"]([\w.\-]+):([\w.\-]+):([\w.\-]+)['"]/g)) add("Maven", `${m[1]}:${m[2]}`, m[3]);
    }
  } catch {
    /* malformed manifest: ignore */
  }
  return out;
}

export function skillsFromDeps(deps: Dep[]): { name: string; category: string; path: string }[] {
  const out = new Map<string, { name: string; category: string; path: string }>();
  for (const d of deps) {
    const n = d.name.toLowerCase();
    const group = n.split(":")[0];
    let hit = DEP_SKILLS[n] ?? DEP_SKILLS[group];
    if (!hit) {
      for (const [k, v] of Object.entries(DEP_SKILLS)) {
        if (k.endsWith("*") && (n.startsWith(k.slice(0, -1)) || group.startsWith(k.slice(0, -1)))) { hit = v; break; }
        if (d.ecosystem === "Maven" && group.startsWith(k + ".")) { hit = v; break; }
        if (d.ecosystem === "Go" && n.startsWith(k)) { hit = v; break; }
      }
    }
    if (hit && !out.has(hit[0])) out.set(hit[0], { name: hit[0], category: hit[1], path: d.path });
  }
  return [...out.values()];
}

// Secret patterns. Matches are reported by type and file only; the value is never stored.
const SECRET_PATTERNS: [string, RegExp][] = [
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_\-]{35}\b/],
  ["Slack token", /\bxox[baprs]-[0-9A-Za-z\-]{10,}\b/],
  ["Stripe live key", /\bsk_live_[0-9a-zA-Z]{20,}\b/],
  ["OpenAI key", /\bsk-(proj-)?[A-Za-z0-9_\-]{32,}\b/],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_\-]{20,}\b/],
  ["Private key", /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ["Database URL with password", /\b(postgres(ql)?|mysql|mongodb(\+srv)?):\/\/[^\s:'"]+:[^\s@'"]{3,}@/],
];

export function scanSecrets(text: string): { type: string; line: number }[] {
  const hits: { type: string; line: number }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && hits.length < 5; i++) {
    if (lines[i].length > 2000) continue;
    for (const [type, re] of SECRET_PATTERNS) if (re.test(lines[i])) hits.push({ type, line: i + 1 });
  }
  return hits;
}

const CLONE_NAMES = /(netflix|amazon|spotify|youtube|twitter|instagram|facebook|whatsapp|airbnb|uber|tinder|discord|slack)[-_ ]?clone|clone[-_ ]?(of[-_ ])?(netflix|amazon|spotify|youtube|twitter|instagram|facebook|whatsapp|airbnb|uber)|^(todo|to-do|weather|calculator|tic-?tac-?toe|portfolio)[-_ ]?(app|list|website)?$/i;

export function looksLikeTutorialName(name: string) {
  return CLONE_NAMES.test(name);
}
