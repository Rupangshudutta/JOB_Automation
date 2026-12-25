"""Tailored resume to PDF: one ATS-friendly column, the same look as your resume (design section 7.3).

Playwright prints the HTML through Microsoft Edge, which every Windows 11 PC has, so no
browser download is needed; it falls back to Playwright's own Chromium if Edge is missing.
Contact details come from the local fact store here, on your laptop, and never from the LLM.
"""
from __future__ import annotations

import re
from html import escape
from pathlib import Path
from typing import Any

from nana_agents.tailoring.facts import Contact

CSS = """
@page { size: A4; margin: 14mm 14mm 14mm 14mm; }
body { font-family: Arial, Helvetica, sans-serif; font-size: 10pt; color: #111; line-height: 1.32; margin: 0; }
h1 { font-size: 22pt; color: #1f3864; margin: 0; }
.headline { font-weight: bold; margin: 1px 0; }
.contact { margin: 0; }
.contact a { color: #1f4e9c; text-decoration: none; }
h2 { font-size: 11pt; color: #1f3864; text-transform: uppercase; border-bottom: 1.2px solid #1f3864;
     margin: 10px 0 4px; padding-bottom: 1px; }
.row { display: flex; justify-content: space-between; gap: 12px; }
.title { font-weight: bold; }
.group-name { font-weight: bold; margin-top: 4px; }
.subtitle { font-style: italic; }
ul { margin: 2px 0 4px 16px; padding: 0; }
li { margin: 1px 0; }
p { margin: 2px 0; }
"""


def _e(value: str | None) -> str:
    return escape(value or "")


def resume_html(content: dict[str, Any], contact: Contact) -> str:
    links = " | ".join(f'<a href="{_e(url)}">{_e(url)}</a>' for url in contact.links)
    contact_line = " | ".join(_e(part) for part in (contact.location, contact.phone, contact.email) if part)
    parts = [
        f"<h1>{_e(contact.name)}</h1>",
        f'<p class="headline">{_e(content.get("headline"))}</p>' if content.get("headline") else "",
        f'<p class="headline">Applying for: {_e(content["target_role"])}</p>' if content.get("target_role") else "",
        f'<p class="contact">{contact_line}</p>',
        f'<p class="contact">{links}</p>' if links else "",
        "<h2>Professional Summary</h2>",
        f"<p>{_e(content['summary'])}</p>",
        "<h2>Technical Skills</h2>",
        *(f"<p><b>{_e(g['category'])}:</b> {_e(', '.join(g['skills']))}</p>" for g in content["skill_groups"]),
    ]
    for kind, heading in (("job", "Professional Experience"), ("project", "Projects")):
        entries = [e for e in content["entries"] if e["kind"] == kind]
        if not entries:
            continue
        parts.append(f"<h2>{heading}</h2>")
        for entry in entries:
            title = _e(entry["title"]) + (f", {_e(entry['organization'])}" if kind == "project" and entry.get("organization") else "")
            parts.append(f'<div class="row"><span class="title">{title}</span><span>{_e(entry.get("dates"))}</span></div>')
            if kind == "job":
                where = ", ".join(x for x in (entry.get("organization"), entry.get("location")) if x)
                parts.append(f"<p>{_e(where)}</p>")
            for group in entry["groups"]:
                if group.get("name"):
                    parts.append(f'<p class="group-name">{_e(group["name"])}</p>')
                if group.get("subtitle"):
                    parts.append(f'<p class="subtitle">{_e(group["subtitle"])}</p>')
                parts.append("<ul>" + "".join(f"<li>{_e(b['text'])}</li>" for b in group["bullets"]) + "</ul>")
    if content.get("additional"):
        parts.append("<h2>Additional Experience</h2>")
        parts.append("<ul>" + "".join(f"<li>{_e(line)}</li>" for line in content["additional"]) + "</ul>")
    if content.get("education"):
        parts.append("<h2>Education</h2>")
        for edu in content["education"]:
            parts.append(f'<div class="row"><span class="title">{_e(edu["degree"])}</span><span>{_e(edu.get("dates"))}</span></div>')
            parts.append(f"<p>{_e(', '.join(x for x in (edu['institution'], edu.get('location')) if x))}</p>")
    if content.get("certifications"):
        parts.append("<h2>Certifications and Training</h2>")
        parts.append("<ul>" + "".join(f"<li>{_e(c)}</li>" for c in content["certifications"]) + "</ul>")
    return f'<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body>{"".join(parts)}</body></html>'


def pdf_filename(name: str, company: str, title: str, version: int) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", f"{name} {company} {title}").strip("-")[:90]
    return f"{slug}-v{version}.pdf"


def render_pdf(html: str, path: Path) -> Path:
    from playwright.sync_api import Error, sync_playwright

    path.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(channel="msedge")
        except Error:
            browser = p.chromium.launch()  # needs `uv run playwright install chromium` once
        try:
            page = browser.new_page()
            page.set_content(html, wait_until="load")
            page.pdf(path=str(path), format="A4", print_background=True, prefer_css_page_size=True)
        finally:
            browser.close()
    return path
