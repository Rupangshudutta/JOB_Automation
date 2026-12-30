/**
 * The fixed test sets. A new score is tuned on SETS.tune only. SETS.held was written and marked before the first
 * vectors were made and is only for checking, so a score that merely learned the first set by heart shows up.
 *
 * Jobs marked live were seen on the site on 2026-12-29 (title, company and skills as shown there). The others are
 * made up, to check the same job in other words, and jobs that only look alike.
 */
// job: [key, title, company, skills, description, daysOld, expMin, live]
const J = (key, title, company, skills, description, days = 5, expMin = null, live = false) => ({ key, title, company, skills, description, days, expMin, live });
const JOBS = [
  // Salesforce, CPQ
  J("sf-dev-motive", "Salesforce Developer", "Motive", "javascript salesforce apex lwc soql sfcpq revenuecloud git salescloud sfdx cicd", "Build Apex and Lightning Web Components for our CPQ and Revenue Cloud org.", 11, null, true),
  J("sf-dev-fund", "Lead Salesforce Developer", "FUNDINGO", "salesforce apex lwc soql restapi git", "Lead developer on a lending platform built on Salesforce.", 6, null, true),
  J("rev-cons", "Salesforce Consultant, Revenue Cloud", "NeuraFlash", "javascript salesforce apex lwc sfcpq revenuecloud visualforce servicecloud mulesoft aws llm", "Deliver quoting, pricing and billing projects on Salesforce Revenue Cloud for our clients.", 10, null, true),
  J("rev-arch", "Salesforce Solution Architect, Revenue Cloud", "NeuraFlash", "salesforce sfcpq revenuecloud servicecloud aws llm", "Design quote-to-cash solutions with CPQ and Billing.", 78, null, true),
  J("sf-support", "Salesforce Support Engineer (Techno Functional)", "Arista Networks", "javascript salesforce apex lwc sfcpq visualforce salescloud servicecloud excel", "Support our Salesforce org.", 6, null, true),
  J("sf-admin", "Salesforce Administrator", "Trader Interactive", "salesforce marketingcloud", "Administer users, reports and campaigns.", 2, 2, true),
  J("valorx", "Software Engineer", "Valorx", "salesforce apex excel", "Build managed packages on the Salesforce platform.", 9, 2, true),
  J("crm-eng", "CRM Platform Engineer", "Harbor Goods", "salesforce apex lwc", "You own our Salesforce org: triggers, components and integrations.", 5, 2),
  J("q2c-analyst", "Lead-to-Order Systems Analyst", "Northwind Devices", "sfcpq salesforce", "Own the systems from quote to invoice: product configuration, price books, approvals and billing.", 5, 3),
  J("price-config", "Pricing and Configuration Engineer", "Kestrel Industrial", "", "Model product bundles, price rules and discount approvals in our quoting tool, so that sales can send a correct quote.", 5, 3),
  // What misleads the Salesforce searches
  J("travel", "Business Travel Consultant - Hebrew - Portugal", "TripActions", "salesforce", "Help travellers change flights and hotels by phone and chat. You log cases in Salesforce.", 2, 5, true),
  J("l1-support", "L1 Technical Support Engineer, (Spanish Speaking)", "Abnormal AI", "salesforce restapi", "First line support for customers in Spanish.", 13, null, true),
  J("sec-eng", "Autonomous Systems Security Engineer", "Anthropic", "git", "Secure autonomous research systems.", 2, null, true),
  J("servicenow", "Lead ServiceNow Developer", "Leidos", "javascript git cicd agile", "Build ServiceNow workflows for a federal customer.", 3, 8, true),
  J("sales-cons", "Internal Sales Consultant", "Definiti LLC", "salesforce", "Sell retirement plan services. Record calls in Salesforce.", 5, null, true),
  J("order-proc", "Salesforce Order Processing Specialist", "LevelUp", "salesforce salescloud", "Enter customer orders by hand.", 3, 2, true),
  J("impl-cons", "Implementation Consultant", "Motive", "salesforce sql", "Set up fleet dashcams for new customers.", 15, 2, true),
  // Hiring
  J("tas-monie", "Talent Acquisition Specialist", "Moniepoint", "", "Hire across Europe: sourcing, interviews and offers.", 1, 3, true),
  J("tas-mindful", "Talent Acquisition Specialist", "Mindful Care", "", "Full cycle hiring for clinics.", 2, null, true),
  J("recruiter-tribal", "Recruiter", "Tribal EM", "excel salesforce", "Source, screen and hire field staff.", 2, 2, true),
  J("recruiter-tech", "Technical Recruiter", "Bluefin Labs", "", "Find and hire engineers. You own sourcing, interviews and offers.", 3, 3),
  J("headhunter", "Hiring Partner, Engineering", "Copperline", "", "Bring great engineers into the company, from first message to signed offer.", 3, 3),
  J("budget", "Budgeting Specialist", "Get Flooring", "excel", "Prepare cost estimates for flooring projects.", 4, 2, true),
  J("claims", "Complex Claims Specialist - Remote", "Selective Insurance", "excel", "Handle liability claims.", 1, null, true),
  J("escal", "Escalations Specialist, Staples Protection", "Staples", "excel", "Solve warranty complaints.", 2, 4, true),
  J("budget-acq", "Customer Acquisition Specialist, Paid Media", "Loomly", "excel", "Buy ads and lower the cost of every new customer.", 3, 2),
  // Operations / cloud
  J("sre", "Site Reliability Engineer", "Quarry", "kubernetes terraform aws linux", "Keep our platform up: alerts, capacity and incident response.", 4, 3),
  J("devops", "DevOps Engineer", "Tidewater", "kubernetes terraform aws cicd", "Run our clusters, pipelines and on-call.", 4, 3),
  J("prod-eng", "Production Engineer", "Lumen Pay", "linux", "Own uptime. Automate deploys, watch dashboards, lead incident reviews.", 4, 3),
  J("site-mgr", "Construction Site Manager", "Granite & Co", "excel", "Run a building site safely and on time.", 2, 3),
  J("reliab-mech", "Reliability Engineer, Rotating Equipment", "Delta Refining", "excel", "Reduce pump and compressor failures at the plant.", 2, 3),
  // Data
  J("ds", "Data Scientist", "Openfield", "python sql machinelearning", "Predict demand with statistical models.", 4, 2),
  J("mle", "Machine Learning Engineer", "Parallax", "python machinelearning pytorch", "Train and ship ranking models.", 4, 3),
  J("applied-sci", "Applied Researcher, Forecasting", "Meridian Grid", "python", "Build models that predict energy use, and test them against history.", 4, 2),
  J("data-entry", "Data Entry Operator", "Ledgerly", "excel sql", "Type invoices into our system.", 1, 0),
  J("lab-sci", "Research Scientist, Protein Chemistry", "Helix Bio", "python", "Run wet lab experiments.", 2, 2),
  // Frontend
  J("fe", "Frontend Engineer", "Papertrail", "javascript typescript react css", "Build our web app.", 4, 2),
  J("ui-eng", "UI Engineer", "Fathom Health", "typescript react css", "Craft accessible interfaces with our design system.", 4, 2),
  J("web-exp", "Software Engineer, Web Experience", "Ridgeway", "react typescript", "Make our customer pages fast and pleasant to use.", 4, 2),
  J("front-desk", "Front Desk Engineer Assistant", "Hotel Marlow", "", "Greet guests and help the building engineer.", 1, 0),
  // Customer
  J("csm", "Customer Success Manager", "Beacon", "salesforce", "Keep customers happy, drive adoption and renewals.", 3, 3),
  J("acct-mgr", "Client Relationship Manager", "Sable", "", "Look after a book of customers: adoption, renewals and growth.", 3, 3),
  J("onboard", "Senior Onboarding Specialist", "Trustwell", "excel python salesforce", "Guide new customers from contract to first use.", 1, 2, true),
];
const P = (role, skills, years = 3) => ({ headline: role, targetRoles: [role], skills: skills.map((name) => ({ name, evidence: "" })), totalYears: years, seniority: "mid", homeCountry: "IN" });
const SF = ["Salesforce", "Apex", "Lightning Web Components", "SOQL", "CPQ", "Revenue Cloud", "Angular", "TypeScript", "JavaScript", "REST APIs", "Git"];
// want: 3 = just right, 2 = good, 1 = near. Everything else counts as wrong. Claude's judgement, not a person's.
const SEARCHES = [
  { name: "Salesforce Developer", kind: "Salesforce", profile: P("Salesforce Developer", SF), want: { "sf-dev-motive": 3, "sf-dev-fund": 3, "crm-eng": 3, valorx: 3, "rev-cons": 2, "rev-arch": 1, "sf-support": 1, "sf-admin": 1 } },
  { name: "Quote to Cash Consultant", kind: "Salesforce, other words", profile: P("Quote to Cash Consultant", ["CPQ", "Salesforce", "Revenue Cloud"]), want: { "rev-cons": 3, "rev-arch": 3, "q2c-analyst": 3, "price-config": 2, "sf-dev-motive": 1, "sf-support": 1 } },
  { name: "CRM Developer", kind: "Salesforce, other words", profile: P("CRM Developer", SF), want: { "crm-eng": 3, "sf-dev-motive": 3, "sf-dev-fund": 3, valorx: 3, "rev-cons": 2, "sf-support": 1, "sf-admin": 1, "rev-arch": 1 } },
  { name: "Talent Acquisition Specialist", kind: "another field", profile: P("Talent Acquisition Specialist", ["Excel"]), want: { "tas-monie": 3, "tas-mindful": 3, "recruiter-tribal": 3, "recruiter-tech": 3, headhunter: 3 } },
  { name: "Site Reliability Engineer", kind: "other words", profile: P("Site Reliability Engineer", ["Kubernetes", "Terraform", "AWS", "Linux"]), want: { sre: 3, devops: 3, "prod-eng": 3 } },
  { name: "Data Scientist", kind: "other words", profile: P("Data Scientist", ["Python", "SQL", "Machine learning"]), want: { ds: 3, mle: 2, "applied-sci": 3 } },
  { name: "Frontend Developer", kind: "other words", profile: P("Frontend Developer", ["React", "TypeScript", "CSS"]), want: { fe: 3, "ui-eng": 3, "web-exp": 3 } },
  { name: "Customer Success Manager", kind: "other words", profile: P("Customer Success Manager", ["Salesforce", "Excel"]), want: { csm: 3, "acct-mgr": 3, onboard: 2 } },
];

const HELD_JOBS = [
  // Java and backend
  J("java-be", "Java Backend Developer", "Orchid Pay", "java spring sql kafka", "Build payment services with Spring.", 4, 3),
  J("srv-eng", "Server-Side Engineer", "Tallow", "java kafka aws", "Design APIs and services that handle millions of orders a day.", 6, 3),
  J("api-eng", "Software Engineer, Payments Platform", "Corvid", "java spring kubernetes", "Own the services that move money between banks.", 3, 3),
  J("barista", "Java Bar Supervisor", "Bean Street", "", "Run a coffee bar and train new baristas.", 1, 1),
  J("backoffice", "Backend Operations Associate", "Nimbus Claims", "excel", "Back office processing of insurance forms.", 1, 1),
  J("js-dev", "JavaScript Developer", "Palmetto", "javascript react css", "Build pages for a travel site.", 2, 2),
  // Testing
  J("qa-auto", "QA Automation Engineer", "Sundial", "selenium java cicd", "Write automated tests for our web app.", 5, 2),
  J("sdet", "Software Development Engineer in Test", "Ferrous", "python selenium", "Build the tools that catch bugs before a release.", 4, 3),
  J("test-lead", "Release Confidence Engineer", "Marlin Apps", "", "Make sure every version works before customers see it: test plans, automated checks and bug reports.", 4, 3),
  J("qa-food", "Quality Assurance Technician, Food Safety", "Greenfield Foods", "excel", "Check products on the packing line for food safety.", 1, 2),
  J("test-prep", "Test Prep Instructor", "Ascend Tutors", "", "Teach students for entrance exams.", 2, 1),
  // Marketing
  J("dm-mgr", "Digital Marketing Manager", "Pebble & Co", "", "Plan and run online campaigns.", 5, 3),
  J("growth", "Growth Lead, Paid and Organic", "Wander", "", "Bring new users through search, social ads and email.", 5, 3),
  J("perf-mkt", "Performance Marketer", "Loom & Lace", "excel", "Own our ad budget across search and social.", 3, 2),
  J("dig-art", "Digital Archives Manager", "City Museum", "excel", "Look after scanned documents and photos.", 1, 3),
  J("mkt-site", "Market Stall Manager", "Harvest Square", "", "Run weekend food stalls.", 1, 2),
  // Finance
  J("fin-an", "Financial Analyst", "Brightwater", "excel sql", "Budgets, forecasts and monthly reports.", 4, 2),
  J("fpa", "FP&A Associate", "Halden", "excel", "Build the yearly plan, track spending against it and explain the gaps to leaders.", 4, 2),
  J("biz-plan", "Business Planning Specialist", "Tern Air", "excel", "Forecast revenue and cost, and prepare the numbers for the board.", 5, 2),
  J("fin-aid", "Financial Aid Counselor", "Lakeside College", "excel", "Help students apply for grants.", 1, 2),
  J("sec-an", "Security Analyst", "Vaultline", "linux python", "Watch for attacks on our network.", 1, 2),
  // Product
  J("pm", "Product Manager", "Canopy", "agile sql", "Decide what we build next, with design and engineering.", 5, 4),
  J("po", "Product Owner", "Rivet Bank", "agile", "Own the backlog of our mobile banking app.", 5, 3),
  J("group-pm", "Head of Roadmap, Mobile", "Juniper Health", "", "Talk to users, choose the problems worth solving and lead a team to ship them.", 5, 4),
  J("prod-line", "Production Manager", "Stonemill Print", "excel", "Run a printing shop floor.", 1, 4),
  J("merch", "Product Demonstrator", "ShopRight", "", "Show kitchen products to shoppers.", 1, 0),
  // Writing
  J("tw", "Technical Writer", "Docket", "git", "Write guides and API references for developers.", 5, 2),
  J("doc-eng", "Documentation Engineer", "Lattice Cloud", "git python", "Keep our developer docs correct and easy to follow.", 5, 3),
  J("dev-edu", "Developer Education Lead", "Quill", "", "Create tutorials and reference material that help programmers use our product.", 5, 3),
  J("tech-sup", "Technical Support Specialist", "Haven IT", "linux", "Answer tickets about laptops and printers.", 1, 1),
  J("grant-w", "Grant Writer", "Open Hands", "", "Write funding requests for a charity.", 1, 2),
];
const HELD_SEARCHES = [
  { name: "Java Backend Developer", kind: "other words", profile: P("Java Backend Developer", ["Java", "Spring Boot", "Kafka", "SQL"]), want: { "java-be": 3, "srv-eng": 3, "api-eng": 3 } },
  { name: "QA Engineer", kind: "other words", profile: P("QA Engineer", ["Selenium", "Java"]), want: { "qa-auto": 3, sdet: 3, "test-lead": 3 } },
  { name: "Digital Marketing Manager", kind: "another field", profile: P("Digital Marketing Manager", ["SEO", "Excel"]), want: { "dm-mgr": 3, growth: 3, "perf-mkt": 3 } },
  { name: "Financial Analyst", kind: "another field", profile: P("Financial Analyst", ["Excel", "SQL"]), want: { "fin-an": 3, fpa: 3, "biz-plan": 3 } },
  { name: "Product Manager", kind: "other words", profile: P("Product Manager", ["Agile", "SQL"]), want: { pm: 3, po: 3, "group-pm": 3 } },
  { name: "Technical Writer", kind: "other words", profile: P("Technical Writer", ["Git"]), want: { tw: 3, "doc-eng": 3, "dev-edu": 3 } },
];

/**
 * Real postings often open with a page about the company. Each job is also tried with one of these in front, to see
 * whether the meaning still comes through.
 */
export const INTROS = [
  "About us. We are a fast growing company with a simple mission: to make everyday work better for millions of people around the world. Founded in 2014, we are backed by leading investors and have teams in twelve countries. We believe that great products come from diverse teams, and we are proud to be recognised as one of the best places to work four years in a row. Our values are at the heart of everything we do: we listen, we care, we move quickly and we own the result. We offer flexible hours, a learning budget, private health cover, generous paid leave and a stipend for your home office. We are an equal opportunity employer and welcome people of every background. ",
  "Who we are. Our story began in a small garage, and today thousands of businesses trust us with what matters most to them. We are customer obsessed, we think big and we never stop learning. Working here means joining a supportive group of curious people who celebrate each other's wins. We are remote first, with yearly meetups in beautiful places. Benefits include stock options, parental leave, wellness days, a phone allowance and matched retirement savings. Please note that we never ask for money during hiring and only write from our own domain. We are happy to make adjustments during the interview process, just tell us what you need. ",
];
export const SETS = { tune: { jobs: JOBS, searches: SEARCHES }, held: { jobs: HELD_JOBS, searches: HELD_SEARCHES } };
