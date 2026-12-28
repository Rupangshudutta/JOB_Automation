import { describe, expect, it } from "vitest";
import { extractProfile, yearsFromDateRanges } from "../src/core/profile";
import { matchesScope } from "../src/core/scope";
import { dropRepeats } from "../src/core/dedupe";
import { rankJobs, skillCoverage, titleSimilarity, seniorityFit, withoutFalseApex } from "../src/core/score";
import { NEAR_WORK, OTHER_WORK, SAME_WORK, workFit } from "../src/core/work";
import { findSkills, findSkillsWithEvidence, slugForSkillName } from "../src/core/skills";
import { canonicalUrl, htmlToText, parseExperienceMin, titleTokens } from "../src/core/text";
import type { CandidateProfile, JobRecord } from "../src/core/types";

describe("skills", () => {
  it("finds Salesforce and web skills, including short ones", () => {
    const found = findSkills("Apex, SOQL, LWC and Lightning Web Components with TypeScript, Node.js and C#");
    expect(found).toEqual(expect.arrayContaining(["apex", "soql", "lwc", "typescript", "nodejs", "csharp"]));
  });
  it("does not read Java inside JavaScript or React inside React Native", () => {
    expect(findSkills("JavaScript developer")).not.toContain("java");
    expect(findSkills("React Native apps")).toEqual(["reactnative"]);
  });
  it("does not match inside longer words", () => {
    expect(findSkills("excellent communication, iOSification")).toEqual([]);
  });
  it("counts Apex in a job only when the job is about Salesforce", () => {
    const akamai = "Site Reliability Engineer II\nLinux, CI/CD and Terraform. Internal events like the APEX Expo and tools such as LinkedIn Learning.";
    expect(findSkills(akamai)).toEqual(["terraform", "cicd", "linux"]);
    expect(findSkills("Engineer at the apex of our CI/CD work")).toEqual(["cicd"]);
    expect(findSkills("Oracle APEX Developer\nPL/SQL and Oracle Forms")).not.toContain("apex");
    expect(findSkills("Salesforce Developer\nApex and LWC, and a trip to the APEX Expo")).toEqual(["salesforce", "apex", "lwc"]);
    expect(findSkills("Developer\nApex, SOQL")).toEqual(["apex", "soql"]);
    expect(findSkills("Senior Apex Developer")).toEqual(["apex"]);
    expect(findSkills("You write Apex triggers")).toEqual(["apex"]);
  });
  it("counts Apex that people list themselves", () => {
    expect(slugForSkillName("Apex")).toBe("apex");
    expect(findSkillsWithEvidence("Languages: Apex, Java").map((skill) => skill.slug)).toEqual(["java", "apex"]);
  });
  it("maps written names to slugs", () => {
    expect(slugForSkillName("Lightning Web Components")).toBe("lwc");
    expect(slugForSkillName("node.js")).toBe("nodejs");
    expect(slugForSkillName("Basket weaving")).toBeNull();
  });
});

describe("text", () => {
  it("turns HTML into readable text, including Greenhouse's escaped HTML", () => {
    expect(htmlToText("<p>Hello&nbsp;<b>world</b></p><ul><li>One</li></ul>")).toBe("Hello world\n\n• One");
    expect(htmlToText("&lt;p&gt;Escaped &amp;amp; fine&lt;/p&gt;")).toBe("Escaped & fine");
  });
  it("drops tracking parameters from URLs", () => {
    expect(canonicalUrl("https://Jobs.Example.com/a/1?utm_source=x&id=7#top")).toBe("https://jobs.example.com/a/1?id=7");
  });
  it("reads required years like Nana does", () => {
    expect(parseExperienceMin("We need 3+ years of experience with Apex")).toBe(3);
    expect(parseExperienceMin("Experience: 2-4 years")).toBe(2);
    expect(parseExperienceMin("Founded 100 years ago, no experience needed")).toBeNull();
  });
  it("normalizes title words", () => {
    expect(titleTokens("Sr. Salesforce Dev (Remote)")).toEqual(["salesforce", "developer"]);
  });
});

describe("profile extraction", () => {
  const resume = [
    "Asha Rao",
    "Salesforce Developer",
    "Kolkata, India | asha@example.com",
    "Experience",
    "Salesforce Developer, Acme — Sep 2023 - Present",
    "Built LWC components and Apex triggers; SOQL tuning; Flow Builder automation.",
    "Skills: TypeScript, Angular, Node.js, PostgreSQL, Git",
    "Education: B.Tech Computer Science, 2019 - 2023",
  ].join("\n");

  it("builds a draft profile with evidence", () => {
    const profile = extractProfile(resume);
    expect(profile.headline).toBe("Salesforce Developer");
    expect(profile.homeCountry).toBe("IN");
    expect(profile.skills.map((skill) => skill.name)).toEqual(expect.arrayContaining(["Apex", "Lightning Web Components", "SOQL", "TypeScript"]));
    expect(profile.skills.find((skill) => skill.name === "Apex")?.evidence).toContain("Apex triggers");
  });
  it("reads the role, not the sentence or the skills around it", () => {
    const roles = (text: string) => extractProfile(text).targetRoles;
    expect(roles("Asha Rao\nSalesforce Developer | Apex, LWC\nSalesforce Developer with one year of experience.")).toEqual(["Salesforce Developer"]);
    expect(roles("Front-end Developer - Example Pvt Ltd")).toEqual(["Front-end Developer"]);
    expect(roles("I worked closely with every engineer on the platform team")).toEqual([]);
  });
  it("counts work date ranges and skips education", () => {
    const years = yearsFromDateRanges(resume, new Date(Date.UTC(2026, 11, 1)));
    expect(years).toBe(3.3); // Sep 2023 to Dec 2026 is 39 months
  });
  it("prefers a stated number of years", () => {
    expect(extractProfile("Java Developer\n4 years of experience in Spring Boot").totalYears).toBe(4);
  });
});

const NOW = Date.UTC(2026, 11, 24);
const job = (overrides: Partial<JobRecord>): JobRecord => ({
  id: "a".repeat(32), source: "test", url: "https://x.test/1", applyUrl: "https://x.test/1", title: "Software Engineer",
  company: "X", location: "Bengaluru", workMode: "office", workModeInferred: true, countries: ["IN"], remoteScope: "not_remote",
  inIndia: true, international: false, skills: [], experienceMin: null, postedAt: NOW - 86_400_000, description: "",
  sourceCredit: { label: "X careers", url: "https://x.test/1" }, ...overrides,
});
const profile: CandidateProfile = {
  headline: "Salesforce Developer", targetRoles: ["Salesforce Developer"],
  skills: [{ name: "Apex", evidence: "" }, { name: "LWC", evidence: "" }, { name: "SOQL", evidence: "" }],
  totalYears: 1.5, seniority: "junior", homeCountry: "IN",
};

describe("scoring", () => {
  it("rewards covering a short skill list over a long one", () => {
    const have = new Set(["apex", "lwc"]);
    expect(skillCoverage(["apex", "lwc"], have)).toBe(1);
    expect(skillCoverage(["apex", "lwc", "java", "aws", "kafka", "spark"], have)).toBeLessThan(0.5);
    expect(skillCoverage([], have)).toBe(0);
  });
  it("scores a listed job again when its Apex was not Salesforce's", () => {
    const who = { ...profile, targetRoles: ["Software Developer"], skills: [...profile.skills, { name: "CI/CD", evidence: "" }] };
    const listed = { title: "Site Reliability Engineer II", description: "CI/CD. Events like the APEX Expo.", experienceMin: null, postedAt: NOW, matched: ["Apex", "CI/CD"], missing: [] };
    const before = rankJobs([job({ ...listed, skills: ["apex", "cicd"] })], who, undefined, NOW)[0]!;
    const after = withoutFalseApex(listed, who, undefined, NOW)!;
    expect(after.matchedSkills).toEqual(["CI/CD"]);
    expect(before.score - after.score).toBe(20); // one skill in place of two
    expect(withoutFalseApex({ ...listed, missing: ["SOQL"] }, who, undefined, NOW)).toBeNull();
    expect(withoutFalseApex({ ...listed, description: "You write Apex classes." }, who, undefined, NOW)).toBeNull();
    expect(withoutFalseApex({ ...listed, matched: ["CI/CD"] }, who, undefined, NOW)).toBeNull();
  });
  it("matches titles through synonyms", () => {
    expect(titleSimilarity("Sr. SFDC Dev", ["Salesforce Developer"])).toBe(1);
    expect(titleSimilarity("Marketing Manager", ["Salesforce Developer"])).toBe(0);
  });
  it("ranks a job above your level lower, but never drops it", () => {
    const fit = (experienceMin: number | null) => seniorityFit({ title: "Developer", experienceMin }, 1.5, "junior");
    expect([fit(1), fit(3), fit(10)]).toEqual([1, 0.6, 0.3]);
  });
  it("does not trust a job that lists a single skill as much as one that lists several", () => {
    const have = new Set(["apex", "python"]);
    expect(skillCoverage(["python"], have)).toBeLessThan(skillCoverage(["apex", "python"], have));
  });
  it("ranks the fitting job first and explains it", () => {
    const ranked = rankJobs(
      [
        job({ id: "b".repeat(32), title: "Data Engineer", skills: ["python", "spark", "aws"] }),
        job({ id: "c".repeat(32), title: "Salesforce Developer", skills: ["salesforce", "apex", "lwc", "soql"] }),
        job({ id: "d".repeat(32), title: "Principal Salesforce Architect", skills: ["apex"], experienceMin: 10 }),
      ],
      profile,
      undefined,
      NOW,
    );
    expect(ranked.map((match) => match.job.id)).toEqual(["c".repeat(32), "d".repeat(32), "b".repeat(32)]);
    expect(ranked[0]!.matchedSkills).toEqual(["Apex", "Lightning Web Components", "SOQL"]);
    expect(ranked[0]!.missingSkills).toEqual(["Salesforce"]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });
});

describe("line of work", () => {
  const skilled = { ...profile, skills: ["Salesforce", "Apex", "LWC", "SOQL", "JavaScript", "TypeScript", "Python"].map((name) => ({ name, evidence: "" })) };
  let next = 0;
  const posting = (title: string, skills: string[], extra: Partial<JobRecord> = {}) => job({ id: String(next++).padStart(32, "0"), title, skills, ...extra });
  const order = (jobs: JobRecord[], who: CandidateProfile = skilled) => rankJobs(jobs, who, undefined, NOW).map((match) => match.job.title);

  it("puts your own work first, whatever skills other jobs mention (titles and skills seen on the live site)", () => {
    const old = { postedAt: NOW - 5 * 86_400_000 };
    const jobs = [
      posting("Technical Support Engineer", ["python", "salesforce", "shell"]),
      posting("Account Executive APAC", ["salesforce", "excel"]),
      posting("Actuarial Analyst - Fully Remote", ["python", "sql"]),
      posting("Customer Success Partner", ["salesforce", "excel"]),
      posting("Junior Instructional Designer", ["salesforce"], { experienceMin: 1 }),
      posting("Salesforce Developer", ["javascript", "salesforce", "apex", "lwc", "soql", "sfcpq", "revenuecloud", "salescloud", "cicd", "git"], old),
      posting("Salesforce Support Engineer", ["javascript", "salesforce", "apex", "lwc", "visualforce", "sfcpq", "salescloud", "servicecloud", "excel"], old),
      posting("Salesforce Consultant, Revenue Cloud", ["javascript", "salesforce", "apex", "lwc", "sfcpq", "servicecloud", "mulesoft", "aws"], old),
      posting("Software Developer", ["javascript", "typescript", "sql", "react", "postgresql"], old),
      posting("Senior Salesforce Developer", ["salesforce", "apex", "lwc", "soql"], { ...old, experienceMin: 8 }),
    ];
    const titles = order(jobs);
    expect(titles).toHaveLength(jobs.length); // nothing is dropped, senior jobs included
    expect(titles.slice(0, 5).sort()).toEqual(["Salesforce Consultant, Revenue Cloud", "Salesforce Developer", "Salesforce Support Engineer", "Senior Salesforce Developer", "Software Developer"]);
    expect(titles.slice(-4).sort()).toEqual(["Account Executive APAC", "Actuarial Analyst - Fully Remote", "Customer Success Partner", "Junior Instructional Designer"]);
  });
  it("ranks a software job with none of your skills above a sales job that names one", () => {
    expect(order([posting("Account Executive", ["salesforce", "excel"]), posting("Software Developer", ["java", "react"], { postedAt: NOW - 5 * 86_400_000 })])[0]).toBe("Software Developer");
  });
  it("works the same for people who do not write software", () => {
    const seller = { ...profile, headline: "Account Executive", targetRoles: ["Account Executive"], skills: [{ name: "Salesforce", evidence: "" }] };
    expect(order([posting("Salesforce Developer", ["salesforce"]), posting("Sales Manager", ["salesforce", "excel"])], seller)[0]).toBe("Sales Manager");
  });
  const fit = (title: string, wanted = ["Salesforce Developer"], titleMatch = titleSimilarity(title, wanted)) => workFit(title, wanted, titleMatch, new Set(["sfcpq"]));
  it.each([
    ["Salesforce Developer - Sales Cloud"], ["Salesforce Sales Cloud Consultant"], ["Salesforce Marketing Cloud Developer"], ["Senior Salesforce Engineer, Sales Systems"],
    ["Software Engineer, Payroll"], ["Software Engineer, Tax"], ["Full Stack Engineer - Talent Products"], ["Backend Engineer, HR Tech"], ["Senior Software Engineer (Growth)"],
    ["Software Engineer II, Customer Support Platform"], ["Engineer for Marketing Automation"], ["Staff Engineer - Accounting"], ["Service Cloud Architect"], ["UI/UX Developer"],
    ["Software Engineer II"], ["Salesforce Administrator"], ["Sales Systems Administrator"], ["Integration Developer & Support Engineer I"], ["Member of Technical Staff"], ["Engineering Manager, Payments"],
    ["Director of Engineering"], ["Forward Deployed Engineer"], ["CPQ Specialist"], ["Salesforce Consultant, Revenue Cloud"], ["AI Builder in Residence | rthmc | Contractor"], ["Robotics and Software Engineering Intern"], ["SDE II"], ["Tech Lead"],
    ["Lead Software Engineer - Customer Success Platform"], ["Senior Customer Reliability Engineer"], ["Salesforce CPQ Consultant - Revenue Cloud"],
  ])("knows %s as your line of work", (title) => expect(fit(title)).toBe(SAME_WORK));
  it.each([
    ["QA Tester"], ["QA Automation Engineer"], ["Quality Analyst"], ["Data Analyst"], ["Data Scientist II, Community Growth"], ["Business Systems Analyst"], ["Technical Support Engineer"], ["Cloud Support Engineer (Night Shift)"],
    ["Salesforce Support Engineer (Techno Functional)"], ["2nd Level Support Specialist"], ["Product Manager, Sales Tools"], ["Developer Advocate"],
    ["Machine Learning Analyst"], ["Software Support Engineer II"], ["L1 Technical Support Engineer, (Spanish Speaking)"], ["Program Manager, Finance – Order-to-Cash Escalations"],
  ])("knows %s as near it", (title) => expect(fit(title)).toBe(NEAR_WORK));
  it.each([
    ["Account Executive"], ["Account Executive APAC"], ["Account Executive, Developer Tools"], ["Sales Engineer"], ["Salesforce Account Executive"], ["Customer Success Manager"], ["Customer Success Partner"],
    ["Junior Instructional Designer"], ["Actuarial Analyst - Fully Remote | Upto $80/hr"], ["Senior Executive Learning Resources (LR) Marketing"], ["Technical Recruiter, Engineering"], ["Director of Sales"], ["Manager, Marketing"],
    ["Business Developer"], ["Tax Consultant"], ["Payroll Administrator"], ["Brand Designer"], ["Mechanical Engineer"], ["Truck Driver"],
    ["Learning and Development Manager"], ["Sr. Sales Commission Analyst"], ["Senior Financial Analyst, Strategic Finance (R&D & Reporting)"], ["Sales Strategy & Operations, Enterprise"], ["Product Marketing Manager, Business Aviation"],
    ["Associate Manager, Growth Marketing Operations"], ["Customer Service Operations Analyst"], ["Enterprise Sales Executive"],
  ])("knows %s as another line of work", (title) => expect(fit(title)).toBe(OTHER_WORK));
  it("takes the closest of the roles you want, and does not judge when you name none", () => {
    expect(fit("Project Manager", ["Salesforce Developer", "Project Manager"])).toBe(SAME_WORK);
    expect(fit("Registered Nurse", ["Marine Biologist"])).toBe(OTHER_WORK);
    expect(fit("Anything", [])).toBe(SAME_WORK);
  });
  it("weighs the word that names your field above the word every tech job shares", () => {
    expect(titleSimilarity("Salesforce Consultant", ["Salesforce Developer"])).toBeGreaterThan(titleSimilarity("ServiceNow Developer", ["Salesforce Developer"]));
    expect(titleSimilarity("Salesforce Engineer", ["Salesforce Developer"])).toBe(1);
  });
});

describe("checkbox rule", () => {
  const remoteIndia = { workMode: "remote" as const, inIndia: true, international: false };
  const officeAbroad = { workMode: "office" as const, inIndia: false, international: true };
  const worldwide = { workMode: "remote" as const, inIndia: true, international: true };
  const unclear = { workMode: "unknown" as const, inIndia: false, international: false };

  it("empty groups mean any, but unclear jobs need the opt-in", () => {
    const any = { where: [], how: [], includeUnclear: false };
    expect([remoteIndia, officeAbroad, worldwide].every((facts) => matchesScope(facts, any))).toBe(true);
    expect(matchesScope(unclear, any)).toBe(false);
    expect(matchesScope(unclear, { ...any, includeUnclear: true })).toBe(true);
  });
  it("India + Remote/WFH", () => {
    const choice = { where: ["india"] as const, how: ["remote"] as const, includeUnclear: false };
    expect(matchesScope(remoteIndia, choice)).toBe(true);
    expect(matchesScope(worldwide, choice)).toBe(true);
    expect(matchesScope(officeAbroad, choice)).toBe(false);
  });
  it("International + Office", () => {
    const choice = { where: ["international"] as const, how: ["office"] as const, includeUnclear: false };
    expect(matchesScope(officeAbroad, choice)).toBe(true);
    expect(matchesScope(remoteIndia, choice)).toBe(false);
  });
});

describe("repeated jobs", () => {
  const listed = (id: string, more: Partial<JobRecord>) => job({ id: id.repeat(32), skills: ["apex"], ...more });
  const open = (jobs: JobRecord[]) => dropRepeats(rankJobs(jobs, profile, undefined, NOW));

  it("shows one opening once, whatever city or site it is listed on", () => {
    const matches = open([
      listed("a", { title: "Apex Developer (Remote, India)", company: "Acme Pvt Ltd", source: "himalayas", location: "India" }),
      listed("b", { title: "Apex Developer - Pune", company: "Acme", source: "greenhouse", location: "Pune" }),
      listed("c", { title: "Apex Developer", company: "ACME Inc.", source: "adzuna", location: "Kolkata" }),
    ]);
    expect(matches.map((match) => match.job.id[0])).toEqual(["b"]); // the employer's own posting is the one kept
    expect(matches[0]!.alsoIn!.sort()).toEqual(["India", "Kolkata"]);
  });
  it("keeps jobs that differ in level, field or company", () => {
    const titles = ["Engineer", "Senior Engineer", "Engineer - Backend", "Engineer - Frontend"].map((title, index) => listed("abcd"[index]!, { title }));
    expect(open([...titles, listed("e", { title: "Engineer", company: "Y" })])).toHaveLength(5);
  });
});
