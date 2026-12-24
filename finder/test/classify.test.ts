import { describe, expect, it } from "vitest";
import { classifyPlace, describePlace } from "../src/core/classify";

/** Golden cases: real-looking location strings and what the checkboxes must see. */
const CASES: { name: string; input: Parameters<typeof classifyPlace>[0]; expect: Partial<ReturnType<typeof classifyPlace>> }[] = [
  { name: "Indian city only", input: { location: "Bengaluru" }, expect: { workMode: "office", workModeInferred: true, inIndia: true, international: false, countries: ["IN"] } },
  { name: "Indian city with state", input: { location: "Gurugram, Haryana, India" }, expect: { inIndia: true, international: false } },
  { name: "remote India", input: { location: "Remote - India" }, expect: { workMode: "remote", remoteScope: "countries", inIndia: true, international: false } },
  { name: "WFH India", input: { location: "Work from home, India" }, expect: { workMode: "remote", inIndia: true } },
  { name: "hybrid Pune", input: { location: "Hybrid - Pune" }, expect: { workMode: "hybrid", workModeInferred: false, inIndia: true } },
  { name: "remote worldwide", input: { location: "Remote (Worldwide)" }, expect: { workMode: "remote", remoteScope: "worldwide", inIndia: true, international: true } },
  { name: "anywhere", input: { location: "Anywhere" , statedMode: "remote" }, expect: { remoteScope: "worldwide", inIndia: true, international: true } },
  { name: "remote Germany", input: { location: "Remote - Germany" }, expect: { workMode: "remote", inIndia: false, international: true, countries: ["DE"] } },
  { name: "remote EU", input: { location: "Remote - European Union" }, expect: { workMode: "remote", remoteScope: "countries", inIndia: false, international: true } },
  { name: "remote US abbreviation", input: { location: "Remote, US" }, expect: { inIndia: false, international: true, countries: ["US"] } },
  { name: "lowercase us is not a country", input: { location: "Join us remotely", statedMode: "remote" }, expect: { countries: [], remoteScope: "unknown" } },
  { name: "San Francisco", input: { location: "San Francisco, CA" }, expect: { workMode: "office", international: true, inIndia: false } },
  { name: "APAC remote", input: { location: "Remote - APAC" }, expect: { inIndia: true, international: true } },
  { name: "EMEA", input: { location: "EMEA" , statedMode: "remote" }, expect: { inIndia: false, international: true } },
  { name: "India and Singapore", input: { location: "Bengaluru | Singapore" }, expect: { inIndia: true, international: true, countries: ["IN", "SG"] } },
  { name: "onsite London", input: { location: "On-site, London" }, expect: { workMode: "office", workModeInferred: false, international: true } },
  { name: "nothing stated", input: { location: null }, expect: { workMode: "unknown", inIndia: false, international: false, remoteScope: "not_remote" } },
  { name: "plain Remote", input: { location: "Remote" }, expect: { workMode: "remote", remoteScope: "unknown", inIndia: false, international: false } },
  { name: "Himalayas India restriction", input: { location: "India", restrictions: ["India"], statedMode: "remote" }, expect: { remoteScope: "countries", inIndia: true, international: false } },
  { name: "Adzuna country wins", input: { location: "Karnataka", sourceCountry: "in" }, expect: { inIndia: true, countries: ["IN"] } },
  { name: "Lever stated hybrid", input: { location: "Singapore, Singapore", statedMode: "hybrid" }, expect: { workMode: "hybrid", workModeInferred: false, international: true } },
  { name: "remote in the title", input: { location: null, title: "Frontend Engineer (Remote)" }, expect: { workMode: "remote" } },
  { name: "Dubai", input: { location: "Dubai" }, expect: { countries: ["AE"], international: true } },
  { name: "Delhi NCR", input: { location: "Delhi NCR" }, expect: { inIndia: true, countries: ["IN"] } },
];

describe("classifyPlace", () => {
  for (const testCase of CASES) {
    it(testCase.name, () => {
      expect(classifyPlace(testCase.input)).toMatchObject(testCase.expect);
    });
  }
});

describe("describePlace", () => {
  it("names the scope in plain words", () => {
    expect(describePlace(classifyPlace({ location: "Remote - India" }))).toBe("Remote, open to India");
    expect(describePlace(classifyPlace({ location: "Remote (Worldwide)" }))).toBe("Remote, open worldwide");
    expect(describePlace(classifyPlace({ location: "Bengaluru" }))).toBe("Office in India (city listed, mode not stated)");
    expect(describePlace(classifyPlace({ location: "Berlin", statedMode: "hybrid" }))).toBe("Hybrid abroad (DE)");
  });
});
