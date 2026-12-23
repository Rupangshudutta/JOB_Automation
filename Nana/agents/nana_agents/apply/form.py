"""Reading and filling Greenhouse, Lever and Ashby application forms with Playwright (design 8.1, 8.2).

The page is read the way a person reads it: one question per field container, its label, its
control and the control's own options. The layouts below come from real forms checked on
2026-11-09. Nothing in this module clicks a submit button: you do that yourself.
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page

from nana_agents.apply.answers import FormField, clean_label

log = logging.getLogger(__name__)

# Where each ATS puts one question, and its title. Checked against live forms on 2026-11-09.
LAYOUTS: dict[str, tuple[str, str]] = {
    "greenhouse": (".field-wrapper, .eeoc__question__wrapper, fieldset.phone-input", "legend, label, .label"),
    "lever": ("li.application-question", ".application-label"),
    "ashby": (".ashby-application-form-field-entry", ".ashby-application-form-question-title"),
}
ATS_NAMES = {"greenhouse": "Greenhouse", "lever": "Lever", "ashby": "Ashby"}


def detect_form(url: str) -> tuple[str, str] | None:
    """(ats, form URL) for a supported application form, else None."""
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https"):
        return None
    segments = [s for s in parts.path.split("/") if s]
    if host.endswith("greenhouse.io") and ("jobs" in segments or "job_app" in segments):
        return "greenhouse", url.strip()
    if re.fullmatch(r"jobs(\.eu)?\.lever\.co", host) and len(segments) >= 2:
        return "lever", urlunsplit(("https", host, f"/{segments[0]}/{segments[1]}/apply", "", ""))
    if host == "jobs.ashbyhq.com" and len(segments) >= 2:
        return "ashby", urlunsplit(("https", host, f"/{segments[0]}/{segments[1]}/application", parts.query, ""))
    return None


_READ_JS = r"""
({container, title}) => {
  const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const text = el => (el ? (el.innerText || el.textContent || '') : '').trim();
  const all = [...document.querySelectorAll(container)];
  const boxes = all.filter(b => !all.some(o => o !== b && b.contains(o)) && visible(b));
  const optionText = (input) => {
    const label = input.closest('label') || (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`));
    return text(label) || input.value || '';
  };
  const out = [];
  boxes.forEach((box) => {
    const controls = [...box.querySelectorAll('input, select, textarea, button[data-option], [role=combobox]')]
      .filter(c => c.getAttribute('aria-hidden') !== 'true' && !(c.tagName === 'INPUT' && ['hidden', 'submit'].includes(c.type)));
    const pick = sel => controls.filter(c => c.matches(sel));
    const files = pick('input[type=file]'), areas = pick('textarea').filter(visible), yesno = pick('button[data-option]');
    const radios = pick('input[type=radio]'), checks = pick('input[type=checkbox]').filter(c => !yesno.length);
    const selects = pick('select'), combos = pick('[role=combobox]');
    const texts = pick('input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=url], input[type=number]')
      .filter(c => c.getAttribute('role') !== 'combobox');
    let kind, main, opts = [];
    if (files.length) { kind = 'file'; main = files[0]; }
    else if (areas.length) { kind = 'textarea'; main = areas[0]; }
    else if (yesno.length) { kind = 'yesno'; main = yesno[0]; opts = yesno; }
    else if (texts.length) {
      main = texts[0];
      kind = (main.getAttribute('aria-autocomplete') === 'list' || main.classList.contains('location-input')) ? 'autocomplete' : 'text';
    }
    else if (radios.length) { kind = 'radio'; main = radios[0]; opts = radios; }
    else if (checks.length > 1) { kind = 'checkboxes'; main = checks[0]; opts = checks; }
    else if (checks.length === 1) { kind = 'checkbox'; main = checks[0]; opts = checks; }
    else if (selects.length) { kind = 'select'; main = selects[0]; }
    else if (combos.length) { kind = 'combobox'; main = combos[0]; }
    else return;
    const i = out.length;
    box.setAttribute('data-nana-box', i);
    main.setAttribute('data-nana', i);
    let options = [];
    if (kind === 'select') options = [...main.options].filter(o => o.value !== '' && !o.disabled).map(o => o.text.trim());
    else if (kind === 'yesno') options = opts.map(b => text(b));
    else options = opts.map(optionText);
    opts.forEach((o, k) => o.setAttribute('data-nana-opt', `${i}:${k}`));
    const titleEl = box.querySelector(title)
      || (main.id && document.querySelector(`label[for="${CSS.escape(main.id)}"]`));
    const label = text(titleEl) || main.getAttribute('aria-label') || main.getAttribute('placeholder') || main.name || '';
    const titleCls = titleEl ? String(titleEl.className || '') : '';
    const required = !!box.querySelector('[required], [aria-required="true"], .required')
      || /[*✱]\s*$/.test(label) || /(^|[\s_-])_?required/i.test(titleCls);
    out.push({index: i, label, kind, required, options, inputType: main.type || ''});
  });
  return out;
}
"""

_OPTION = "[role=option]:visible, .dropdown-results > div:visible"


def read_fields(page: Page, ats: str) -> list[FormField]:
    container, title = LAYOUTS[ats]
    raw: list[dict[str, Any]] = page.evaluate(_READ_JS, {"container": container, "title": title})
    fields: list[FormField] = []
    for item in raw:
        # Keep every option, even an unlabeled one: position k is the k-th data-nana-opt input on the page.
        kind, options = item["kind"], tuple(clean_label(x) for x in item["options"])
        if kind == "combobox":
            options = _combobox_options(page, item["index"])
            if not options:
                kind = "autocomplete"  # options appear only after typing, e.g. a location search
        label = clean_label(item["label"])
        if not label:
            continue
        fields.append(FormField(index=item["index"], label=label, kind=kind, required=bool(item["required"]),
                                options=options, input_type=item["inputType"]))
    return fields


def _combobox_options(page: Page, index: int) -> tuple[str, ...]:
    control = page.locator(f'[data-nana="{index}"]')
    try:
        control.click(timeout=3000)
        page.wait_for_timeout(400)
        texts = page.locator("[role=option]:visible").all_inner_texts()
        control.press("Escape")
    except PlaywrightError as exc:
        log.info("could not open dropdown %d: %s", index, exc)
        return ()
    return tuple(dict.fromkeys(clean_label(t) for t in texts if t.strip()))


@dataclass
class FillOutcome:
    ok: bool
    detail: str = ""


@dataclass
class Filler:
    page: Page
    resume_pdf: Path
    warnings: list[str] = field(default_factory=list)

    def fill(self, f: FormField, value: str) -> FillOutcome:
        try:
            return getattr(self, f"_{f.kind}")(f, value)
        except PlaywrightError as exc:
            return FillOutcome(False, f"could not fill: {str(exc).splitlines()[0][:200]}")

    def _control(self, f: FormField):
        return self.page.locator(f'[data-nana="{f.index}"]')

    def _text(self, f: FormField, value: str) -> FillOutcome:
        control = self._control(f)
        control.fill(value)
        return FillOutcome(control.input_value() == value, "" if control.input_value() == value else "the page changed the value")

    _textarea = _text

    def _file(self, f: FormField, value: str) -> FillOutcome:
        self._control(f).set_input_files(str(self.resume_pdf))
        count = self._control(f).evaluate("el => el.files ? el.files.length : 0")
        return FillOutcome(count == 1, "" if count == 1 else "the upload did not register")

    def _select(self, f: FormField, value: str) -> FillOutcome:
        self._control(f).select_option(label=value)
        chosen = self._control(f).evaluate("el => el.options[el.selectedIndex] ? el.options[el.selectedIndex].text.trim() : ''")
        return FillOutcome(clean_label(chosen) == value, "" if clean_label(chosen) == value else f"selected {chosen!r}")

    def _option_input(self, f: FormField, value: str):
        return self.page.locator(f'[data-nana-opt="{f.index}:{f.options.index(value)}"]')

    def _radio(self, f: FormField, value: str) -> FillOutcome:
        return self._tick(self._option_input(f, value))

    def _checkboxes(self, f: FormField, value: str) -> FillOutcome:
        results = [self._tick(self._option_input(f, part)) for part in value.split("\n") if part]
        return FillOutcome(all(r.ok for r in results), "; ".join(r.detail for r in results if r.detail))

    @staticmethod
    def _tick(control) -> FillOutcome:
        try:
            control.check(timeout=3000)
        except PlaywrightError:  # custom-styled inputs hide the real box behind their label
            control.check(force=True, timeout=3000)
        return FillOutcome(control.is_checked(), "" if control.is_checked() else "the option did not stay selected")

    def _yesno(self, f: FormField, value: str) -> FillOutcome:
        button = self._option_input(f, value)
        if button.get_attribute("aria-pressed") != "true":
            button.click()
        pressed = button.get_attribute("aria-pressed") == "true"
        return FillOutcome(pressed, "" if pressed else "the button did not stay pressed")

    def _combobox(self, f: FormField, value: str) -> FillOutcome:
        control = self._control(f)
        control.click()
        control.press_sequentially(value[:40], delay=20)
        option = self.page.locator(_OPTION).filter(has_text=re.compile(rf"^\s*{re.escape(value)}\s*$", re.I)).first
        try:
            option.click(timeout=4000)
        except PlaywrightError:
            control.press("Escape")
            return FillOutcome(False, f"{value!r} was not offered")
        shown = self.page.locator(f'[data-nana-box="{f.index}"]').inner_text()
        return FillOutcome(value.lower() in shown.lower(), "" if value.lower() in shown.lower() else "the choice did not stay selected")

    def _autocomplete(self, f: FormField, value: str) -> FillOutcome:
        """Location searches: type, then pick the first suggestion that names the same place."""
        control = self._control(f)
        control.fill("")
        control.press_sequentially(value, delay=30)
        first_part = value.split(",")[0].strip().lower()
        suggestions = self.page.locator(_OPTION)
        try:
            suggestions.first.wait_for(timeout=5000)
        except PlaywrightError:
            return FillOutcome(True, "typed; the page offered no suggestions to pick")
        for i in range(min(suggestions.count(), 10)):
            if first_part and first_part in suggestions.nth(i).inner_text().lower():
                suggestions.nth(i).click()
                return FillOutcome(True)
        control.press("Escape")
        return FillOutcome(False, "no suggestion matched; check this field")

    def _checkbox(self, f: FormField, value: str) -> FillOutcome:  # never called: consent boxes are left for you
        return FillOutcome(False, "left for you")
