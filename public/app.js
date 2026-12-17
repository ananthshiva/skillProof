{
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const safeUrl = (u) => (/^https:\/\/(github\.com|osv\.dev)\//.test(String(u)) ? esc(u) : "#");
  const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
  const REPO = /^[A-Za-z0-9._-]{1,100}$/;
  const LANG_COLORS = ["#111214", "#ff4f00", "#8a8f98", "#ffb38a", "#3d4047", "#c7c9ce"];
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");
  const year = (iso) => (iso ? new Date(iso).getFullYear() : "");
  const paras = (t) => esc(t).split(/\n{2,}/).map((x) => `<p>${x.replace(/\n/g, "<br>")}</p>`).join("");
  let pollTimer = null;
  let current = null;
  const view = () => (new URLSearchParams(location.search).get("view") === "hirer" ? "hirer" : "candidate");

  // ---------- routing ----------
  // /u/<login>          whole-user portfolio
  // /p/<owner>/<repo>   single project page
  function parseTarget(raw) {
    const t = raw.trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "");
    const [owner, repo] = t.split("/");
    if (!LOGIN.test(owner || "")) return null;
    if (repo !== undefined && !REPO.test(repo)) return null;
    return repo ? `/p/${owner}/${repo}` : `/u/${owner}`;
  }
  for (const id of ["#search", "#search2"]) {
    $(id).addEventListener("submit", (e) => {
      e.preventDefault();
      const path = parseTarget(e.target.querySelector("input").value);
      if (!path) return toast("Enter a GitHub username, or owner/repository.");
      history.pushState(null, "", path);
      route();
    });
  }
  addEventListener("popstate", route);
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-nav]");
    if (!a) return;
    e.preventDefault();
    history.pushState(null, "", a.getAttribute("href"));
    route();
    scrollTo(0, 0);
  });

  function route() {
    clearTimeout(pollTimer);
    const m = location.pathname.match(/^\/(u)\/([^/]+)\/?$|^\/(p)\/([^/]+)\/([^/]+)\/?$/);
    $("#home").hidden = !!m;
    $("#report").hidden = !m;
    if (!m) return (document.title = "SkillProof");
    const target = m[1] ? decodeURIComponent(m[2]) : `${decodeURIComponent(m[4])}/${decodeURIComponent(m[5])}`;
    $("#q").value = target;
    load(target);
  }

  const api = (action, target) => `/api/${action}/${target.split("/").map(encodeURIComponent).join("/")}`;

  async function load(target) {
    const res = await fetch(api("report", target));
    if (res.ok) return render(await res.json());
    const body = await res.json().catch(() => ({}));
    if (res.status === 400) return showError(body.error);
    const st = body.status?.state;
    if (st === "running" || st === "queued") return waitFor(target, body.status.startedAt);
    start(target);
  }

  async function start(target) {
    showLoading(target);
    const res = await fetch(api("analyze", target), { method: "POST" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) return showError(body.error || "Something went wrong.");
    if (body.state === "complete") return load(target);
    waitFor(target, body.startedAt || new Date().toISOString());
  }

  function waitFor(target, startedAt) {
    showLoading(target);
    const tick = async () => {
      const res = await fetch(api("status", target));
      const s = await res.json().catch(() => ({}));
      if (s.state === "complete") return load(target);
      if (s.state === "failed") return showError(`The analysis failed${s.error ? `: ${s.error}` : ""}. Try again later.`);
      const sec = Math.round((Date.now() - Date.parse(startedAt || Date.now())) / 1000);
      const el = $("#elapsed");
      if (el) el.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} elapsed`;
      pollTimer = setTimeout(tick, 4000);
    };
    tick();
  }

  function showLoading(target) {
    const isProject = target.includes("/");
    $("#report").innerHTML = `<div class="wrap loading"><h1>Reading ${esc(target)}…</h1>
      <p class="lead">Collecting ${isProject ? "the repository" : "repositories"} and commits, then having AI write up the architecture, challenges, features, docs and interview prep, and checking every claim against the code. ${isProject ? "This takes about a minute." : "Larger profiles take a few minutes the first time."} After that the page loads instantly.</p>
      <div class="meter"><i></i></div><p class="small" id="elapsed"></p></div>`;
  }

  function showError(msg) {
    $("#report").innerHTML = `<div class="wrap loading"><h1>Couldn't build this page</h1><p class="lead error">${esc(msg)}</p><p><a href="/" data-nav>Back to search</a></p></div>`;
  }

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.append(t);
    setTimeout(() => t.remove(), 2400);
  }

  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done); } catch { toast("Couldn't copy. Select the text instead."); }
  }

  // ---------- page ----------
  function render(r) {
    const isProject = r.kind === "project";
    const p0 = isProject ? r.repos[0] : null;
    const verified = r.skills.filter((s) => s.evidence.some((e) => e.source === "ai")).length;
    const figures = isProject
      ? [
          [p0?.authorship.share == null ? "?" : `${Math.round(p0.authorship.share * 100)}%`, "of commits by the developer"],
          [verified, "technologies proven in code"],
          [p0?.portfolio?.features.length ?? 0, "features shipped"],
          [r.flags.length, "points to question", r.flags.length > 0],
          [r.vulnerabilities.length, "security findings", r.vulnerabilities.some((v) => v.severity !== "low")],
        ]
      : [
          [verified, "skills proven in code"],
          [r.totals.reposAnalyzed, `projects featured, of ${r.totals.reposOwned} repos`],
          [r.totals.mergedPrsElsewhere, "PRs merged in others' projects"],
          [r.flags.length, "points to question", r.flags.length > 0],
          [r.vulnerabilities.length, "security findings", r.vulnerabilities.some((v) => v.severity !== "low")],
        ];
    const title = isProject ? p0.repo.name : r.profile.name || r.login;
    const tagline = isProject ? p0.portfolio?.tagline || p0.repo.description || "" : r.profile.bio || "";

    $("#report").innerHTML = `
    <div class="rhead"><div class="wrap">
      <div class="who">
        <img src="${esc(r.profile.avatarUrl)}" alt="">
        <div><h1>${esc(title)}</h1>
          ${tagline ? `<p class="tagline">${esc(tagline)}</p>` : ""}
          <div class="meta">${isProject ? `by <a href="/u/${esc(r.login)}" data-nav>${esc(r.profile.name || r.login)}</a> · <a href="${safeUrl(p0.repo.url)}">${esc(r.project)}</a>` : `<a href="${safeUrl(r.profile.htmlUrl)}">github.com/${esc(r.login)}</a> · on GitHub since ${year(r.profile.createdAt)}`} · generated ${fmtDate(r.generatedAt)} · AI: ${esc(r.aiProvider)}</div></div>
        <div class="actions">
          <div class="switch" role="group" aria-label="View">
            <button data-view="candidate" aria-pressed="${view() === "candidate"}">Candidate view</button>
            <button data-view="hirer" aria-pressed="${view() === "hirer"}">Hirer view</button>
          </div>
          <button class="btn" id="copy">Copy link</button></div>
      </div>
      <div class="figures">${figures.map(([n, l, w]) => `<div class="fig${w ? " warn" : ""}"><b>${esc(n)}</b><span>${esc(l)}</span></div>`).join("")}</div>
    </div></div>
    ${view() === "hirer" ? (isProject ? projectHirer(p0, r) : userHirer(r, verified)) : isProject ? projectBody(p0, r) : userBody(r, verified)}
    <div class="wrap notes">${r.notes.map((n) => `<p>${esc(n)}</p>`).join("")}</div>`;

    current = r;
    $("#copy").addEventListener("click", () => copy(location.href, view() === "hirer" ? "Link to the hirer view copied." : "Link copied. Paste it in your resume."));
    $("#report").querySelectorAll("[data-view]").forEach((b) =>
      b.addEventListener("click", () => {
        const u = new URL(location.href);
        if (b.dataset.view === "hirer") u.searchParams.set("view", "hirer");
        else u.searchParams.delete("view");
        u.hash = "";
        history.replaceState(null, "", u);
        render(current);
      }),
    );
    $("#report").querySelectorAll("[data-copy]").forEach((b) =>
      b.addEventListener("click", () => copy(b.closest("[data-copy-root]").querySelector("[data-copy-text]").innerText, "Copied.")),
    );
    document.title = `${title} · SkillProof`;
  }

  function userBody(r, verified) {
    return `
    <section class="block"><div class="wrap">
      <h2>${verified ? `${verified} skills demonstrated in code the developer committed` : "Skills found in the code"}</h2>
      <p class="sub">Open a skill to see the exact lines and the commit behind it. The bar is a depth score from how the code uses it, how many projects use it and how recently.</p>
      <div class="legend"><span><i class="a"></i>Shown in code, checked against commits</span><span><i></i>From languages and dependency files only</span></div>
      <div class="skills">${r.skills.map(skillRow).join("") || `<p class="small">No skills found in public code.</p>`}</div>
    </div></section>

    <section class="block"><div class="wrap">
      <h2>Projects</h2>
      <p class="sub">Each project has its own page with architecture, engineering challenges, features shipped, documentation and interview prep.</p>
      <div class="projlist">${r.repos.map((p) => projectCard(p, r)).join("")}</div>
    </div></section>

    ${r.mergedPrs.length ? `<section class="block"><div class="wrap">
      <h2>Work merged into other people's projects</h2>
      <p class="sub">${esc(r.totals.mergedPrsElsewhere)} merged pull requests in repositories the developer doesn't own. Other maintainers reviewed and accepted these.</p>
      <div class="items">${r.mergedPrs.map((p) => `<div class="item"><span class="tag">${esc(p.repo)}</span><div><a href="${safeUrl(p.url)}">${esc(p.title)}</a> <span class="small">${fmtDate(p.mergedAt)}</span></div></div>`).join("")}</div>
    </div></section>` : ""}

    <div class="wrap"><p class="hint">Hiring? Switch to the <a href="?view=hirer">hirer view</a> for authorship, integrity flags, the security review and questions to ask.</p></div>
    ${r.otherRepos.length ? `<div class="wrap notes"><p>Not featured: ${r.otherRepos.slice(0, 30).map((o) => `<a href="${safeUrl(o.url)}">${esc(o.name)}</a>${o.fork ? " (fork)" : ""}`).join(", ")}.</p></div>` : ""}`;
  }

  function projectCard(p, r) {
    const pf = p.portfolio;
    const techs = (pf?.technologies ?? []).slice(0, 8);
    const share = p.authorship.share;
    return `<a class="proj" href="/p/${esc(r.login)}/${esc(p.repo.name)}${view() === "hirer" ? "?view=hirer" : ""}" data-nav>
      <h3>${esc(p.repo.name)}</h3>
      <p>${esc(pf?.tagline || p.summary || p.repo.description || "No description.")}</p>
      <div class="chips">${techs.map((t) => `<span class="tag${t.evidence.some((e) => e.source === "ai") ? " ai" : ""}">${esc(t.name)}</span>`).join("")}</div>
      <div class="small">${share == null ? "" : `${Math.round(share * 100)}% written by the developer · `}${pf ? `${pf.features.length} features · ${pf.challenges.length} challenges` : "basic read only"} · updated ${fmtDate(p.repo.pushedAt)}</div>
    </a>`;
  }

  const SECTIONS = [
    ["tech", "Technologies"],
    ["architecture", "Architecture"],
    ["challenges", "Challenges"],
    ["features", "Features shipped"],
    ["docs", "Documentation"],
    ["interview", "Interview prep"],
  ];

  function projectBody(p, r) {
    const pf = p.portfolio;
    const langs = Object.entries(p.languages).sort((a, b) => b[1] - a[1]);
    const total = langs.reduce((a, [, b]) => a + b, 0) || 1;
    const none = (what) => `<p class="small">${esc(what)}</p>`;
    const link = (url, where) => (url ? ` <a class="code" href="${safeUrl(url)}"><code>${esc(where)}</code></a>` : ` <span class="tag">no code found</span>`);
    return `
    <nav class="secnav"><div class="wrap scroll">${SECTIONS.map(([id, l]) => `<a href="#${id}">${esc(l)}</a>`).join("")}</div></nav>

    <section class="block" id="tech"><div class="wrap">
      <h2>Technologies actually used</h2>
      <p class="sub">Each one links to the lines where this project uses it. Ones marked "listed" only appear in dependency files.</p>
      <div class="langs big">${langs.slice(0, 6).map(([, b], i) => `<i style="width:${(b / total) * 100}%;background:${LANG_COLORS[i]}"></i>`).join("")}</div>
      <div class="small">${langs.slice(0, 6).map(([l, b]) => `${esc(l)} ${Math.round((b / total) * 100)}%`).join(" · ")}</div>
      <div class="skills" style="margin-top:16px">${(pf?.technologies ?? []).map(techRow).join("") || none("No technologies found.")}</div>
    </div></section>

    <section class="block" id="architecture"><div class="wrap">
      <h2>Architecture and design decisions</h2>
      ${pf?.architecture.overview ? `<div class="prose">${paras(pf.architecture.overview)}</div>` : none("The AI review did not run for this project.")}
      ${pf?.architecture.components.length ? `<div class="comps">${pf.architecture.components.map((c) => `<div class="comp"><b>${esc(c.name)}</b><p>${esc(c.responsibility)}</p>${c.paths.map((x) => `<a href="${safeUrl(x.url)}"><code>${esc(x.path)}</code></a>`).join(" ")}</div>`).join("")}</div>` : ""}
      ${pf?.architecture.decisions.length ? `<h3>Decisions</h3><div class="items">${pf.architecture.decisions.map((d) => `<div class="item one"><div><b>${esc(d.decision)}</b>${link(d.url, d.where)}<p>${esc(d.reason)}</p><p class="small"><b>Trade-off:</b> ${esc(d.tradeoff)}</p></div></div>`).join("")}</div>` : ""}
    </div></section>

    <section class="block" id="challenges"><div class="wrap">
      <h2>Complexity and engineering challenges</h2>
      <div class="items">${(pf?.challenges ?? []).map((c) => `<div class="item"><span class="sev ${esc(c.complexity)}">${esc(c.complexity)}</span><div><b>${esc(c.title)}</b>${link(c.url, c.where)}<p>${esc(c.explanation)}</p></div></div>`).join("") || none("No notable challenges identified.")}</div>
    </div></section>

    <section class="block" id="features"><div class="wrap">
      <h2>Features shipped</h2>
      <p class="sub">Only features we could tie to a commit, release, file or the README are listed.</p>
      <ul class="feats">${(pf?.features ?? []).map((f) => `<li><a href="${safeUrl(f.url)}"><b>${esc(f.name)}</b></a> <span class="tag">${esc(f.source)}</span><br><span class="small">${esc(f.description)}</span></li>`).join("") || `<li class="small">No features could be tied to evidence.</li>`}</ul>
    </div></section>

    <section class="block" id="docs"><div class="wrap">
      <h2>Project documentation</h2>
      ${pf?.documentation.overview ? `<div class="prose">${paras(pf.documentation.overview)}</div>` : ""}
      ${pf?.documentation.setup.length ? `<h3>Setup</h3><div class="code-block" data-copy-root><button class="btn ghost small-btn" data-copy>Copy</button><pre data-copy-text>${pf.documentation.setup.map(esc).join("\n")}</pre></div>` : ""}
      ${pf?.documentation.modules.length ? `<h3>Module map</h3><table class="stack"><thead><tr><th>Path</th><th>Purpose</th></tr></thead><tbody>${pf.documentation.modules.map((m) => `<tr><td><a href="${safeUrl(m.url)}"><code>${esc(m.path)}</code></a></td><td>${esc(m.purpose)}</td></tr>`).join("")}</tbody></table>` : ""}
      ${!pf?.documentation.overview && !pf?.documentation.modules.length ? none("No documentation generated.") : ""}
    </div></section>

    <section class="block" id="interview"><div class="wrap">
      <h2>Interview-ready explanations</h2>
      ${pf?.interview.pitch ? `<div class="pitch" data-copy-root><h3>30-second pitch</h3><blockquote data-copy-text>${esc(pf.interview.pitch)}</blockquote><button class="btn ghost small-btn" data-copy>Copy</button></div>` : none("No interview prep generated.")}
      ${pf?.interview.deepDive ? `<h3>Deep dive</h3><div class="prose">${paras(pf.interview.deepDive)}</div>` : ""}
      ${pf?.interview.qa.length ? `<h3>Likely questions</h3>${pf.interview.qa.map((q) => `<details class="qa"><summary>${esc(q.question)}</summary><div class="prose">${paras(q.answer)}</div></details>`).join("")}` : ""}
    </div></section>

    <div class="wrap"><p class="hint">Hiring? Switch to the <a href="?view=hirer">hirer view</a> for authorship, integrity flags, the security review and questions to ask.</p></div>`;
  }

  function authorship(p) {
    const sh = p.authorship.share;
    return `<div class="small">Written by the developer: <b>${sh == null ? "unknown" : `${Math.round(sh * 100)}%`}</b> of ${esc(p.authorship.totalCommits ?? "?")} commits${p.authorship.otherContributors ? `, ${esc(p.authorship.otherContributors)} other contributors` : ""} · ${["tests", "ci", "docker"].map((k) => `${p.practices[k] ? "✓" : "✗"} ${k === "ci" ? "CI" : k[0].toUpperCase() + k.slice(1)}`).join(" · ")}</div>
      <div class="own"><i style="width:${sh == null ? 0 : Math.round(sh * 100)}%"></i></div>`;
  }

  function askList(p) {
    const qa = p.portfolio?.interview.qa ?? [];
    const asks = p.questions.map((q) => `<details class="qa"><summary>${esc(q)}</summary><p class="small">Ask for specifics from this code; a real author can point to the file and explain the trade-off.</p></details>`);
    const withAnswers = qa.map((q) => `<details class="qa"><summary>${esc(q.question)}</summary><p class="small"><b>A strong answer covers:</b></p><div class="prose">${paras(q.answer)}</div></details>`);
    return [...asks, ...withAnswers].join("") || `<p class="small">No questions generated.</p>`;
  }

  function hirerProject(p, r, full) {
    const pf = p.portfolio;
    const flags = r.flags.filter((f) => f.repo === p.repo.name);
    const vulns = r.vulnerabilities.filter((v) => v.repo === p.repo.name);
    const listed = (pf?.technologies ?? []).filter((t) => !t.evidence.some((e) => e.source === "ai"));
    const proven = (pf?.technologies ?? []).filter((t) => t.evidence.some((e) => e.source === "ai"));
    const link = (url, where) => (url ? ` <a class="code" href="${safeUrl(url)}"><code>${esc(where)}</code></a>` : ` <span class="tag">no code found</span>`);
    return `<article class="repo hirer">
      <h3>${full ? "Authorship" : `<a href="/p/${esc(r.login)}/${esc(p.repo.name)}?view=hirer" data-nav>${esc(p.repo.name)}</a>`}</h3>
      ${full ? "" : `<p class="desc">${esc(pf?.tagline || p.summary || p.repo.description || "")}</p>`}
      ${authorship(p)}
      <h4>Technologies</h4>
      <p class="small"><b>Proven in their code:</b> ${proven.map((t) => `${esc(t.name)} (${esc(t.level)})`).join(", ") || "none"}${listed.length ? `<br><b>Only listed in dependencies:</b> ${listed.map((t) => esc(t.name)).join(", ")}` : ""}</p>
      ${full && pf?.architecture.decisions.length ? `<h4>Design decisions to probe</h4><ul>${pf.architecture.decisions.map((d) => `<li><b>${esc(d.decision)}</b>${link(d.url, d.where)}. Trade-off: ${esc(d.tradeoff)}</li>`).join("")}</ul>` : ""}
      ${full && pf?.challenges.length ? `<h4>Claimed complexity</h4><ul>${pf.challenges.map((c) => `<li><span class="sev ${esc(c.complexity)}">${esc(c.complexity)}</span> ${esc(c.title)}${link(c.url, c.where)}</li>`).join("")}</ul>` : ""}
      ${p.unbackedClaims.length ? `<h4>README claims the code doesn't show</h4><ul>${p.unbackedClaims.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
      ${!full && (flags.length || vulns.length) ? `<p class="small warnline">${flags.length} point${flags.length === 1 ? "" : "s"} to question · ${vulns.length} security finding${vulns.length === 1 ? "" : "s"}</p>` : ""}
      ${p.aiDropped ? `<p class="small">${esc(p.aiDropped)} AI claim${p.aiDropped > 1 ? "s were" : " was"} dropped because the cited lines didn't check out.</p>` : ""}
      <h4>Questions to ask</h4>${full ? askList(p) : `<ul>${p.questions.slice(0, 3).map((q) => `<li>${esc(q)}</li>`).join("")}</ul>`}
    </article>`;
  }

  function userHirer(r, verified) {
    return `
    <section class="block"><div class="wrap">
      <h2>${verified} skills verified against code this person committed</h2>
      <p class="sub">Orange bars are skills the AI found in code and that we confirmed against the person's own commits. Grey bars come from languages and dependency files only, so treat them as unverified.</p>
      <div class="skills">${r.skills.map(skillRow).join("") || `<p class="small">No skills found in public code.</p>`}</div>
    </div></section>
    <section class="block"><div class="wrap">
      <h2>Project by project</h2>
      <p class="sub">How much each project is their own work, what is proven versus only listed, and what to ask.</p>
      <div class="repos">${r.repos.map((p) => hirerProject(p, r, false)).join("")}</div>
    </div></section>
    ${verificationBlock(r)}
    ${r.mergedPrs.length ? `<section class="block"><div class="wrap"><h2>Accepted by other maintainers</h2><p class="sub">${esc(r.totals.mergedPrsElsewhere)} merged pull requests in projects they don't own.</p><div class="items">${r.mergedPrs.map((p) => `<div class="item"><span class="tag">${esc(p.repo)}</span><div><a href="${safeUrl(p.url)}">${esc(p.title)}</a> <span class="small">${fmtDate(p.mergedAt)}</span></div></div>`).join("")}</div></div></section>` : ""}`;
  }

  function projectHirer(p, r) {
    return `
    <section class="block"><div class="wrap">
      <h2>What to verify in ${esc(p.repo.name)}</h2>
      <p class="sub">${esc(p.summary || p.portfolio?.tagline || "")}</p>
      ${hirerProject(p, r, true)}
    </div></section>
    ${verificationBlock(r)}`;
  }

  function verificationBlock(r, compact) {
    return `
    <section class="block"><div class="wrap">
      <h${compact ? 3 : 2}>Points to question</h${compact ? 3 : 2}>
      <p class="sub">Patterns that often mean code was copied, imported or padded. Each can have a good explanation: ask, don't assume.</p>
      <div class="items">${r.flags.map(flagRow).join("") || `<p class="empty">No integrity flags.</p>`}</div>
      <h${compact ? 3 : 2} style="margin-top:28px">Security review</h${compact ? 3 : 2}>
      <p class="sub">From AI code review, secret scanning and the OSV database of known-vulnerable packages. Locations only; no exploit details or secret values are shown.</p>
      <div class="items">${r.vulnerabilities.map(vulnRow).join("") || `<p class="empty">No security problems found in the files read.</p>`}</div>
    </div></section>`;
  }

  function skillRow(s) {
    const ai = s.evidence.some((e) => e.source === "ai");
    return `<details class="skill${ai ? " ai" : ""}"><summary>
      <span class="nm">${esc(s.name)}</span><span class="lv">${esc(s.level)} · ${esc(s.category)}</span>
      <span class="bar"><i style="width:${Math.max(4, Math.min(100, Number(s.score) || 0))}%"></i></span>
      <span class="rp">${s.repos.map(esc).join(", ")} · ${year(s.firstSeen)}${year(s.lastSeen) !== year(s.firstSeen) ? `–${year(s.lastSeen)}` : ""}</span>
    </summary><ul class="ev">${s.evidence.map(evRow).join("")}</ul></details>`;
  }

  function techRow(t) {
    const ai = t.evidence.some((e) => e.source === "ai");
    const w = { basic: 33, intermediate: 66, advanced: 100 }[t.level] ?? 33;
    return `<details class="skill${ai ? " ai" : ""}"><summary>
      <span class="nm">${esc(t.name)}</span><span class="lv">${ai ? esc(t.level) : "listed"} · ${esc(t.category)}</span>
      <span class="bar"><i style="width:${ai ? w : 12}%"></i></span>
    </summary><ul class="ev">${t.evidence.map(evRow).join("")}</ul></details>`;
  }

  function evRow(e) {
    const lines = e.startLine ? `:${e.startLine}${e.endLine && e.endLine !== e.startLine ? `–${e.endLine}` : ""}` : "";
    return `<li>${e.source === "ai" ? '<span class="tag ai">code</span>' : '<span class="tag">listed</span>'}
      <a href="${safeUrl(e.url)}"><code>${esc(e.repo)}/${esc(e.path)}${lines}</code></a>
      ${e.commitUrl ? ` · <a href="${safeUrl(e.commitUrl)}">their commit</a>` : ""}
      ${e.note ? `<span class="n">${esc(e.note)}</span>` : ""}</li>`;
  }

  function flagRow(f) {
    return `<div class="item"><span class="sev ${esc(f.severity)}">${esc(f.severity)}</span><div>
      <b>${esc(f.repo)}</b>: ${esc(f.text)} ${f.url ? `<a href="${safeUrl(f.url)}">Look</a>` : ""}
      <div class="q">${esc(f.question)}</div></div></div>`;
  }

  function vulnRow(v) {
    return `<div class="item"><span class="sev ${esc(v.severity)}">${esc(v.severity)}</span><div>
      <b>${esc(v.title)}</b> <span class="tag">${esc(v.category)}</span><br>
      <span class="small">${esc(v.repo)}${v.path ? ` · <a href="${safeUrl(v.url)}">${esc(v.path)}</a>` : ""}</span>
      <div class="q">${esc(v.question)}</div></div></div>`;
  }

  route();
}
