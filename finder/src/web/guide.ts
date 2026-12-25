/**
 * The interactive guide. Every demo calls the same modules the site uses
 * (core/classify, core/scope, core/score), so what people try here is exactly
 * how real searches behave. Sample jobs are made up and labelled as such.
 */
import { classifyPlace, describePlace } from "../core/classify";
import { matchesScope, type ScopeChoice } from "../core/scope";
import { rankJobs } from "../core/score";
import { skillBySlug } from "../core/skills";
import type { CandidateProfile, HowOption, JobRecord, WhereOption } from "../core/types";

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const DAY = 86_400_000;
const NOW = Date.now();

/** Sample jobs: places go through the real classifier, so the facts are what the site would store. */
function sample(id: string, title: string, company: string, location: string | null, skills: string[], extra: Partial<JobRecord> = {}): JobRecord {
  const place = classifyPlace({ location, statedMode: extra.workMode ?? null, title });
  return {
    id, source: "sample", url: "#", applyUrl: "#", title, company, location, ...place, skills,
    experienceMin: null, postedAt: NOW - 2 * DAY, description: "", sourceCredit: { label: "sample", url: "#" }, ...extra,
  };
}

const JOBS: JobRecord[] = [
  sample("j1", "Salesforce Developer", "Kestrel Cloud", "Remote - India", ["salesforce", "apex", "lwc", "soql"]),
  sample("j2", "Frontend Engineer", "Northwind Labs", "Remote (Worldwide)", ["react", "typescript", "css"]),
  sample("j3", "Apex Developer", "Mango Systems", "Hybrid - Pune", ["salesforce", "apex", "sfflows"]),
  sample("j4", "Full-stack Developer", "Tidewater", "Bengaluru", ["angular", "nodejs", "postgresql"], { experienceMin: 3 }),
  sample("j5", "Backend Engineer", "Fjord Data", "Remote - Germany", ["golang", "kafka", "kubernetes"]),
  sample("j6", "Salesforce CPQ Consultant", "Harbor & Co", "On-site, London", ["salesforce", "sfcpq", "apex"], { experienceMin: 4 }),
  sample("j7", "Software Engineer", "Plainview", "Remote", ["typescript", "aws"]),
  sample("j8", "Data Engineer", "Lumen Analytics", "Remote - APAC", ["python", "spark", "airflow"]),
  sample("j9", "QA Engineer", "Quietpath", null, ["playwright", "javascript"]),
];

// ── 1. the checkbox simulator ────────────────────────────────────────────────

function choice(): ScopeChoice {
  const where: WhereOption[] = [];
  const how: HowOption[] = [];
  if ($<HTMLInputElement>("w-india").checked) where.push("india");
  if ($<HTMLInputElement>("w-intl").checked) where.push("international");
  if ($<HTMLInputElement>("h-remote").checked) how.push("remote");
  if ($<HTMLInputElement>("h-hybrid").checked) how.push("hybrid");
  if ($<HTMLInputElement>("h-office").checked) how.push("office");
  return { where, how, includeUnclear: $<HTMLInputElement>("unclear").checked };
}

function drawSimulator(): void {
  const current = choice();
  const list = $("sim-jobs");
  list.replaceChildren();
  let shown = 0;
  for (const job of JOBS) {
    const on = matchesScope(job, current);
    if (on) shown++;
    const item = el("li", on ? "job on" : "job off");
    item.append(el("strong", "", job.title), el("span", "co", `${job.company} · ${job.location ?? "location not stated"}`), el("span", "why", on ? describePlace(job) : `Hidden: ${describePlace(job)}`));
    list.append(item);
  }
  $("sim-count").textContent = `${shown} of ${JOBS.length} sample jobs shown.`;
}

for (const id of ["w-india", "w-intl", "h-remote", "h-hybrid", "h-office", "unclear"]) $(id).addEventListener("change", drawSimulator);
drawSimulator();

// ── 2. the location classifier ───────────────────────────────────────────────

const LOCATIONS = ["Remote - India", "Bengaluru", "Hybrid - Pune", "Remote (Worldwide)", "Remote - Germany", "San Francisco, CA", "Remote - APAC", "Remote", "Work from home, India"];

function drawPlace(): void {
  const text = $<HTMLInputElement>("loc").value;
  const facts = classifyPlace({ location: text });
  const rows: [string, string][] = [
    ["Work mode", facts.workMode + (facts.workModeInferred ? " (city listed, mode not stated)" : "")],
    ["Countries", facts.countries.join(", ") || "none named"],
    ["Counts for India", facts.inIndia ? "yes" : "no"],
    ["Counts for International", facts.international ? "yes" : "no"],
    ["Shown as", describePlace(facts)],
  ];
  const list = $("loc-facts");
  list.replaceChildren();
  for (const [term, value] of rows) list.append(el("dt", "", term), el("dd", "", value));
}

const presets = $("loc-presets");
for (const text of LOCATIONS) {
  const button = el("button", "chip", text);
  button.type = "button";
  button.addEventListener("click", () => {
    $<HTMLInputElement>("loc").value = text;
    drawPlace();
  });
  presets.append(button);
}
$("loc").addEventListener("input", drawPlace);
drawPlace();

// ── 3. the score ─────────────────────────────────────────────────────────────

const SKILL_CHOICES = ["salesforce", "apex", "lwc", "soql", "typescript", "react", "angular", "nodejs", "python", "aws"];
const mine = new Set(["salesforce", "apex", "lwc", "typescript"]);

function profile(): CandidateProfile {
  const years = Number($<HTMLInputElement>("years").value);
  return {
    headline: "Salesforce Developer",
    targetRoles: ["Salesforce Developer", "Software Engineer"],
    skills: [...mine].map((slug) => ({ name: skillBySlug(slug)?.name ?? slug, evidence: "" })),
    totalYears: years,
    seniority: years < 2 ? "junior" : years < 5 ? "mid" : years < 9 ? "senior" : "lead",
    homeCountry: "IN",
  };
}

function bar(label: string, value: number): HTMLElement {
  const row = el("div", "bar-row");
  const track = el("span", "track");
  const fill = el("span", "fill");
  fill.style.width = `${Math.round(value * 100)}%`;
  track.append(fill);
  row.append(el("span", "bar-label", label), track, el("span", "bar-value", `${Math.round(value * 100)}%`));
  return row;
}

function drawScores(): void {
  $("years-out").textContent = $<HTMLInputElement>("years").value;
  const ranked = rankJobs(JOBS, profile(), undefined, NOW).slice(0, 5);
  const list = $("score-list");
  list.replaceChildren();
  for (const match of ranked) {
    const item = el("li", "scored");
    const head = el("div", "scored-head");
    head.append(el("strong", "", `${match.job.title} · ${match.job.company}`), el("span", "big", String(match.score)));
    item.append(
      head,
      bar("Skills", match.breakdown.skills),
      bar("Title", match.breakdown.title),
      bar("Seniority", match.breakdown.seniority),
      el("p", "small", match.missingSkills.length ? `You may lack: ${match.missingSkills.join(", ")}` : "You have every skill this job lists."),
    );
    list.append(item);
  }
  const hidden = JOBS.length - rankJobs(JOBS, profile(), undefined, NOW).length;
  if (hidden > 0) list.append(el("li", "small", `${hidden} sample job${hidden > 1 ? "s" : ""} hidden for asking far more years than you have.`));
}

const chips = $("skill-chips");
for (const slug of SKILL_CHOICES) {
  const button = el("button", "chip", skillBySlug(slug)?.name ?? slug);
  button.type = "button";
  button.setAttribute("aria-pressed", String(mine.has(slug)));
  button.addEventListener("click", () => {
    if (mine.has(slug)) mine.delete(slug);
    else mine.add(slug);
    button.setAttribute("aria-pressed", String(mine.has(slug)));
    drawScores();
  });
  chips.append(button);
}
$("years").addEventListener("input", drawScores);
drawScores();

// ── 4. local LLM setup commands, with this site's own origin ─────────────────

const origin = /^https?:$/.test(location.protocol) && !location.hostname.endsWith("claudeusercontent.com") ? location.origin : "https://your-site.workers.dev";
$("cmd-llama").textContent = `.\\llamafile.exe --server --model your-model.gguf --port 8080 -c 8192 -np 1 --cors-origins ${origin}`;
$("cmd-win").textContent = `setx OLLAMA_ORIGINS "${origin}"`;
$("cmd-mac").textContent = `launchctl setenv OLLAMA_ORIGINS "${origin}"`;
$("cmd-linux").textContent = `sudo systemctl edit ollama.service\n# add under [Service]:\nEnvironment="OLLAMA_ORIGINS=${origin}"\nsudo systemctl daemon-reload && sudo systemctl restart ollama`;

for (const button of document.querySelectorAll<HTMLButtonElement>("button.copy")) {
  button.addEventListener("click", () => {
    const text = $(button.dataset.copy ?? "").textContent ?? "";
    navigator.clipboard.writeText(text).then(
      () => (button.textContent = "Copied"),
      () => (button.textContent = "Select and copy"),
    );
  });
}

const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
function selectTab(tab: HTMLButtonElement): void {
  for (const other of tabs) {
    const active = other === tab;
    other.setAttribute("aria-selected", String(active));
    other.tabIndex = active ? 0 : -1;
    $(other.getAttribute("aria-controls") ?? "").hidden = !active;
  }
}
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const next = tabs.at((index + (event.key === "ArrowRight" ? 1 : -1)) % tabs.length)!;
    next.focus();
    selectTab(next);
  });
});

// ── 5. sources table ─────────────────────────────────────────────────────────

const SOURCES: [string, string, string][] = [
  ["Greenhouse, Lever, Ashby boards", "Company careers pages, India and abroad", "Public JSON published for embedding; link to the original posting"],
  ["Adzuna", "India and 15 more countries, any work mode", "Free display with a visible Adzuna label linking back; excerpts only; no login wall"],
  ["Himalayas", "Remote jobs, filtered by country", "Show only on our own site, credit Himalayas, Apply uses its own link"],
  ["Remote OK", "Remote jobs worldwide", "Link back to Remote OK"],
  ["We Work Remotely, Remotive", "Remote jobs", "Not used: their terms forbid a public job search site"],
  ["LinkedIn, Naukri, Indeed", "Everything", "Never scraped. The results page offers a LinkedIn search link you open yourself"],
];
const body = $("source-rows");
for (const [name, covers, rule] of SOURCES) {
  const row = el("tr", "");
  row.append(el("td", "name", name), el("td", "", covers), el("td", "", rule));
  body.append(row);
}
