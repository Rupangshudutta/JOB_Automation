"""Find contact emails in a job posting's own text (design sections 9.1 to 9.3).

The rule here: only an address the posting itself gives. No scraping and no guessing firstname.lastname@.
(A Go with AI run can also ask Hunter.io, with your own key: see hunter.py.) A regex can only return characters that are
in the posting, so the To: address is always copied from here, never from LLM output.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

OBFUSCATIONS = [
    (re.compile(r"\s*[\[({]\s*at\s*[\])}]\s*", re.I), "@"),
    (re.compile(r"\s*[\[({]\s*dot\s*[\])}]\s*", re.I), "."),
]
EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
SENTENCE_END = re.compile(r"[.!?](?=\s|$)|\n")
APPLY_WORDS = re.compile(r"\b(resume|cv|apply|application|send|hr|recruit\w*|hiring|careers?|talent|portfolio)\b", re.I)
# Addresses for accommodations, privacy, fraud warnings or examples are not for job applications.
SKIP_WORDS = re.compile(
    r"\b(privacy|accommodations?|adjustments?|disabilit\w*|medical|fraud\w*|scam\w*|phishing|unsubscribe|support|"
    r"e\.?g|example|never ask)\b",
    re.I,
)
SYSTEM_MAILBOXES = {"noreply", "no-reply", "donotreply", "do-not-reply", "notifications", "mailer-daemon"}
# Mailboxes that never take job applications, whatever the sentence around them says.
NON_HIRING_MAILBOXES = re.compile(
    r"^(privacy|dpo|gdpr|legal|compliance|security|abuse|fraud|accommodations?|reasonableaccommodations?|"
    r"accessibility|support|help|press|media|billing|sales|info)\b",
    re.I,
)
FREE_MAIL_DOMAINS = {
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "yahoo.in", "yahoo.co.in",
    "icloud.com", "proton.me", "protonmail.com", "aol.com", "zoho.com", "rediffmail.com", "gmx.com", "mail.com",
}
COMPANY_NOISE = {"inc", "llc", "ltd", "pvt", "private", "limited", "corp", "corporation", "company", "co", "the",
                 "technologies", "technology", "solutions", "services", "international", "group", "global", "labs"}


@dataclass(frozen=True)
class Contact:
    email: str
    sentence: str
    domain_verified: bool
    name: str | None = None


def sentence_around(text: str, start: int, end: int) -> str:
    left = max((m.end() for m in SENTENCE_END.finditer(text, 0, start)), default=0)
    right_match = SENTENCE_END.search(text, end)
    right = right_match.start() if right_match else len(text)
    return text[left:right].strip()


def domain_matches_company(email: str, company: str) -> bool:
    """True when the address's domain carries the company's name, e.g. jobs@mitremedia.com for Mitre Media.

    Free-mail domains never match: fake postings often use them (some real small firms do too, so
    those are kept but flagged, and only sent if you tick them).
    """
    domain = email.rsplit("@", 1)[-1].lower()
    if domain in FREE_MAIL_DOMAINS:
        return False
    label = re.sub(r"[^a-z0-9]", "", ".".join(domain.split(".")[:-1]))
    words = [w for w in re.findall(r"[a-z0-9]+", company.lower()) if w not in COMPANY_NOISE]
    if not words or not label:
        return False
    joined = "".join(words)
    return joined in label or label in joined or any(len(w) >= 4 and w in label for w in words)


def find_jd_contacts(jd_text: str, company: str) -> list[Contact]:
    text = jd_text
    for pattern, replacement in OBFUSCATIONS:
        text = pattern.sub(replacement, text)

    found: dict[str, Contact] = {}
    for match in EMAIL.finditer(text):
        email = match.group(0).lower()
        local = email.split("@")[0]
        if local in SYSTEM_MAILBOXES or NON_HIRING_MAILBOXES.match(local) or email in found:
            continue
        sentence = sentence_around(text, match.start(), match.end())
        # Words are judged without any address in them: "careers@x.com" must not count as the word "careers".
        words = EMAIL.sub(" ", sentence)
        # Skip words count before the address ("If you need accommodations, contact ..."), not in what follows it.
        before = EMAIL.sub(" ", sentence[: max(sentence.lower().find(email), 0)])
        if SKIP_WORDS.search(before) or not APPLY_WORDS.search(words):
            continue
        found[email] = Contact(email=email, sentence=sentence[:500], domain_verified=domain_matches_company(email, company))
    return list(found.values())
