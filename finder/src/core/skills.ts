/**
 * The skills dictionary. One entry per skill: a slug (letters and digits only, so
 * it is also a clean full-text token in D1), a display name, the patterns that
 * find it in free text, and a weight (2 = core skill, 1 = normal, 0.5 = generic).
 *
 * The same dictionary reads resumes (in the browser) and job descriptions (in the
 * Worker), so "LWC" in a resume and "Lightning Web Components" in a JD meet as
 * the same slug. Tech roles only for now (decision recorded in the README);
 * adding a field means adding entries here and a test.
 */
export interface SkillDef {
  slug: string;
  name: string;
  patterns: string[];
  weight: number;
}

const S = (slug: string, name: string, patterns: string[], weight = 1): SkillDef => ({ slug, name, patterns, weight });

export const SKILLS: readonly SkillDef[] = [
  // Languages
  S("javascript", "JavaScript", ["javascript", "ecmascript", "es6"], 2),
  S("typescript", "TypeScript", ["typescript"], 2),
  S("python", "Python", ["python"], 2),
  S("java", "Java", ["java(?!\\s*script)"], 2),
  S("kotlin", "Kotlin", ["kotlin"], 2),
  S("swift", "Swift", ["swift(?:ui)?"], 2),
  S("csharp", "C#", ["c#", "c sharp"], 2),
  S("cplusplus", "C++", ["c\\+\\+", "cpp"], 2),
  S("golang", "Go", ["golang", "go lang", "go \\(golang\\)"], 2),
  S("rust", "Rust", ["rust(?:lang)?"], 2),
  S("php", "PHP", ["php"], 2),
  S("ruby", "Ruby", ["ruby"], 2),
  S("scala", "Scala", ["scala"], 2),
  S("dart", "Dart", ["dart"], 1),
  S("sql", "SQL", ["sql"], 0.5),
  S("bash", "Shell scripting", ["bash", "shell scripting", "powershell"], 0.5),
  // Salesforce
  S("salesforce", "Salesforce", ["salesforce", "sfdc", "force\\.com"], 2),
  S("apex", "Apex", ["apex(?! legends)"], 2),
  S("lwc", "Lightning Web Components", ["lwc", "lightning web components?"], 2),
  S("aura", "Aura Components", ["aura components?", "lightning aura"], 1),
  S("soql", "SOQL", ["soql", "sosl"], 2),
  S("visualforce", "Visualforce", ["visualforce"], 1),
  S("sfflows", "Salesforce Flows", ["salesforce flows?", "flow builder", "record[ -]triggered flows?"], 1),
  S("sfcpq", "CPQ", ["cpq", "configure[ -]price[ -]quote", "steelbrick"], 2),
  S("revenuecloud", "Revenue Cloud", ["revenue cloud", "salesforce billing", "revenue lifecycle management"], 1),
  S("salescloud", "Sales Cloud", ["sales cloud"], 1),
  S("servicecloud", "Service Cloud", ["service cloud"], 1),
  S("experiencecloud", "Experience Cloud", ["experience cloud", "community cloud"], 1),
  S("marketingcloud", "Marketing Cloud", ["marketing cloud", "pardot", "account engagement"], 1),
  S("mulesoft", "MuleSoft", ["mulesoft"], 1),
  S("sfdx", "Salesforce CLI", ["sfdx", "salesforce cli", "sf cli"], 1),
  // Frontend
  S("react", "React", ["react(?:\\.?js)?(?! native)"], 2),
  S("reactnative", "React Native", ["react native"], 2),
  S("angular", "Angular", ["angular(?:js)?"], 2),
  S("vue", "Vue", ["vue(?:\\.?js)?"], 2),
  S("svelte", "Svelte", ["svelte(?:kit)?"], 1),
  S("nextjs", "Next.js", ["next\\.?js"], 1),
  S("nuxt", "Nuxt", ["nuxt(?:\\.?js)?"], 1),
  S("rxjs", "RxJS", ["rxjs"], 1),
  S("redux", "Redux", ["redux"], 1),
  S("html", "HTML", ["html5?"], 0.5),
  S("css", "CSS", ["css3?", "scss", "sass"], 0.5),
  S("tailwind", "Tailwind CSS", ["tailwind(?:css)?"], 1),
  S("flutter", "Flutter", ["flutter"], 2),
  S("android", "Android", ["android"], 1),
  S("ios", "iOS", ["ios"], 1),
  // Backend
  S("nodejs", "Node.js", ["node\\.?js", "node js"], 2),
  S("express", "Express", ["express\\.?js", "expressjs"], 1),
  S("nestjs", "NestJS", ["nest\\.?js"], 1),
  S("django", "Django", ["django"], 1),
  S("flask", "Flask", ["flask"], 1),
  S("fastapi", "FastAPI", ["fastapi"], 1),
  S("spring", "Spring", ["spring boot", "spring framework", "springboot"], 1),
  S("dotnet", ".NET", ["\\.net(?: core)?", "asp\\.net", "dotnet"], 1),
  S("rails", "Ruby on Rails", ["rails", "ruby on rails"], 1),
  S("laravel", "Laravel", ["laravel"], 1),
  S("graphql", "GraphQL", ["graphql"], 1),
  S("restapi", "REST APIs", ["rest(?:ful)? apis?", "rest services"], 0.5),
  S("grpc", "gRPC", ["grpc"], 1),
  S("microservices", "Microservices", ["microservices?"], 1),
  S("kafka", "Kafka", ["kafka"], 1),
  S("rabbitmq", "RabbitMQ", ["rabbitmq"], 1),
  // Data stores
  S("postgresql", "PostgreSQL", ["postgres(?:ql)?"], 1),
  S("mysql", "MySQL", ["mysql"], 1),
  S("mongodb", "MongoDB", ["mongo(?:db)?"], 1),
  S("redis", "Redis", ["redis"], 1),
  S("elasticsearch", "Elasticsearch", ["elasticsearch", "opensearch"], 1),
  S("dynamodb", "DynamoDB", ["dynamodb"], 1),
  S("sqlite", "SQLite", ["sqlite"], 1),
  S("prisma", "Prisma", ["prisma"], 1),
  S("supabase", "Supabase", ["supabase"], 1),
  S("firebase", "Firebase", ["firebase"], 1),
  // Cloud and DevOps
  S("aws", "AWS", ["aws", "amazon web services"], 2),
  S("azure", "Azure", ["azure"], 2),
  S("gcp", "Google Cloud", ["gcp", "google cloud"], 2),
  S("cloudflare", "Cloudflare Workers", ["cloudflare(?: workers?)?", "durable objects"], 1),
  S("docker", "Docker", ["docker"], 1),
  S("kubernetes", "Kubernetes", ["kubernetes", "k8s"], 1),
  S("terraform", "Terraform", ["terraform"], 1),
  S("cicd", "CI/CD", ["ci/cd", "ci cd", "continuous integration"], 0.5),
  S("githubactions", "GitHub Actions", ["github actions"], 1),
  S("jenkins", "Jenkins", ["jenkins"], 1),
  S("linux", "Linux", ["linux"], 0.5),
  S("git", "Git", ["git(?!hub|lab)"], 0.5),
  // Data and AI
  S("machinelearning", "Machine learning", ["machine learning", "ml engineer", "ml models?"], 2),
  S("deeplearning", "Deep learning", ["deep learning", "neural networks?"], 1),
  S("llm", "LLMs", ["llms?", "large language models?", "generative ai", "genai"], 1),
  S("nlp", "NLP", ["nlp", "natural language processing"], 1),
  S("pytorch", "PyTorch", ["pytorch"], 1),
  S("tensorflow", "TensorFlow", ["tensorflow"], 1),
  S("pandas", "pandas", ["pandas"], 1),
  S("spark", "Spark", ["spark", "pyspark"], 1),
  S("airflow", "Airflow", ["airflow"], 1),
  S("dbt", "dbt", ["dbt"], 1),
  S("snowflake", "Snowflake", ["snowflake"], 1),
  S("tableau", "Tableau", ["tableau"], 1),
  S("powerbi", "Power BI", ["power ?bi"], 1),
  S("excel", "Excel", ["excel"], 0.5),
  // Testing
  S("jest", "Jest", ["jest"], 1),
  S("vitest", "Vitest", ["vitest"], 1),
  S("jasmine", "Jasmine", ["jasmine", "karma"], 1),
  S("playwright", "Playwright", ["playwright"], 1),
  S("cypress", "Cypress", ["cypress"], 1),
  S("selenium", "Selenium", ["selenium"], 1),
  S("pytest", "pytest", ["pytest"], 1),
  // Practice
  S("agile", "Agile", ["agile", "scrum"], 0.5),
  S("systemdesign", "System design", ["system design", "distributed systems?"], 1),
  S("security", "Application security", ["owasp", "application security", "appsec"], 1),
  S("figma", "Figma", ["figma"], 1),
];

interface CompiledSkill extends SkillDef {
  regex: RegExp;
}

// (?<![\w#+.]) and (?![\w#+]) are word edges that also respect "C#", "C++" and ".NET".
const COMPILED: CompiledSkill[] = SKILLS.map((skill) => ({
  ...skill,
  regex: new RegExp(`(?<![\\w#+])(?:${skill.patterns.join("|")})(?![\\w#+])`, "i"),
}));

const BY_SLUG = new Map(SKILLS.map((skill) => [skill.slug, skill]));
const BY_NAME = new Map(SKILLS.map((skill) => [skill.name.toLowerCase(), skill]));

export function skillBySlug(slug: string): SkillDef | undefined {
  return BY_SLUG.get(slug);
}

/** Turns a user- or LLM-written skill name into the dictionary slug, if it is one we know. */
export function slugForSkillName(name: string): string | null {
  const known = BY_NAME.get(name.trim().toLowerCase());
  if (known) return known.slug;
  for (const skill of COMPILED) {
    if (skill.regex.test(name)) return skill.slug;
  }
  return null;
}

/** All dictionary skills found in a text, as slugs, in dictionary order. */
export function findSkills(text: string): string[] {
  if (!text) return [];
  return COMPILED.filter((skill) => skill.regex.test(text)).map((skill) => skill.slug);
}

/** Like findSkills, plus the first line each skill was found on (shown to the user as evidence). */
export function findSkillsWithEvidence(text: string): { slug: string; name: string; evidence: string }[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const found: { slug: string; name: string; evidence: string }[] = [];
  for (const skill of COMPILED) {
    const line = lines.find((candidate) => skill.regex.test(candidate));
    if (line) found.push({ slug: skill.slug, name: skill.name, evidence: line.slice(0, 240) });
  }
  return found;
}

export function skillWeight(slug: string): number {
  return BY_SLUG.get(slug)?.weight ?? 1;
}

/** How each named skill is written in these texts: {"Kubernetes": ["K8s", "kubernetes"]}. Skills we have no patterns for are left out. */
export function skillWording(names: readonly string[], ...texts: string[]): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const name of names) {
    const skill = COMPILED.find((candidate) => candidate.name === name);
    if (!skill) continue;
    const everywhere = new RegExp(skill.regex.source, "gi");
    const words = new Set(texts.flatMap((text) => [...text.matchAll(everywhere)].map((match) => match[0].slice(0, 60))));
    if (words.size) found[name] = [...words].slice(0, 10);
  }
  return found;
}
