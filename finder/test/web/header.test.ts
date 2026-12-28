// @vitest-environment happy-dom
/** Every page has the same header, so that a person finds the way from any of them. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function header(path: string): HTMLElement {
  const html = readFileSync(`${process.cwd()}/${path}`, "utf8");
  const element = document.createElement("div");
  element.innerHTML = html.slice(html.indexOf('<header class="site">'), html.indexOf("</header>"));
  return element;
}
const PAGES = [
  ["src/web/index.html", "Find jobs"],
  ["src/web/guide.html", "How it works"],
  ["src/web/privacy.html", null],
  ["nana/src/app/app.html", "Nana"],
] as const;

describe("header", () => {
  it.each(PAGES)("of %s links to every page and marks the open one", (path, open) => {
    const links = [...header(path).querySelectorAll(".site-links a")];
    expect(links.map((link) => link.textContent)).toEqual(["Find jobs", "Nana", "How it works"]);
    expect(links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent)).toEqual(open ? [open] : []);
  });
});
