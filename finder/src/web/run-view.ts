/**
 * One job of a Go with AI run on the page: where it stands, the resume's score, what Nana needs to know, and the
 * email to the hiring contact. Text from postings, forms and the AI is only ever set as text, never as HTML.
 *
 * The page asks Nana for news every few seconds, so a card is drawn again only when its job changed, and what the
 * visitor has typed but not yet sent is put back.
 */
import { downloadFrom, jobState, type Run, type RunJob, type RunQuestion, type SkillAnswer } from "./nana";

type Make = (tag: string, props?: Record<string, string>, ...children: (Node | string | null)[]) => HTMLElement;
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

export interface RunActions {
  answerSkills(job: RunJob, answers: SkillAnswer[]): Promise<Run>;
  answerForm(job: RunJob, answers: { askId: string; answer: string; remember: "global" | "company" | "no" }[]): Promise<Run>;
  saveEmail(job: RunJob, email: { to: string; subject: string; body: string }): Promise<Run>;
  emailSent(job: RunJob): Promise<Run>;
  submitted(job: RunJob): Promise<Run>;
  /** What an action answered: the run as it is now. */
  changed(run: Run): void;
}

export function gmailDraft(email: { to: string; subject: string; body: string }): string {
  const q = encodeURIComponent;
  return `https://mail.google.com/mail/?view=cm&fs=1&to=${q(email.to)}&su=${q(email.subject)}&body=${q(email.body)}`;
}

export function makeRunView(h: Make, safeHref: (url: string) => string | null, act: RunActions) {
  const cards = new Map<string, { seen: string; node: HTMLElement }>();
  const link = (href: string, text: string, className = "") =>
    h("a", { href, target: "_blank", rel: "noopener noreferrer nofollow", ...(className ? { class: className } : {}) }, text);

  const card = (job: RunJob): HTMLElement => {
    const id = `${job.runId}:${job.position}`;
    const state = jobState(job);
    const href = safeHref(job.url);
    const problem = h("p", { class: "status error", role: "alert" });
    problem.hidden = true;
    const node = h("li", { class: `run-job ${state.tone}`, "data-job": id });
    const value = (name: string) => (node.querySelector<Field>(`[name="${CSS.escape(`${id}:${name}`)}"]`)?.value ?? "").trim();

    /** A button that asks Nana for something. While it waits the card's buttons are off, and a problem is said on the card. */
    const button = (text: string, work: () => Promise<Run | void>, primary = false) => {
      const made = h("button", { type: "button", class: primary ? "primary" : "ghost" }, text) as HTMLButtonElement;
      made.addEventListener("click", async () => {
        const all = [...node.querySelectorAll("button")];
        for (const other of all) other.disabled = true;
        problem.hidden = true;
        try {
          const run = await work();
          if (run) {
            for (const typed of node.querySelectorAll<HTMLElement>("[data-typed]")) delete typed.dataset.typed;
            act.changed(run);
          }
        } catch (error) {
          problem.textContent = (error as Error).message;
          problem.hidden = false;
        } finally {
          for (const other of all) other.disabled = false;
        }
      });
      return made;
    };

    const skills = () => {
      const asked = job.ats?.ask ?? [];
      if (job.state !== "asking" || !asked.length) return null;
      const send = async () => {
        const answers = asked.map((skill, index) => ({ skill, has: value(`skill${index}`), detail: value(`detail${index}`) || null }));
        const open = answers.filter((answer) => !answer.has).map((answer) => answer.skill);
        if (open.length) throw new Error(`Choose yes or no for ${open.join(", ")}.`);
        return act.answerSkills(job, answers.map((answer) => ({ ...answer, has: answer.has === "yes" })));
      };
      return h(
        "div",
        { class: "ask" },
        h("p", {}, "This job asks for these, and your resume does not show them. Say yes only to what you have really used: it goes on this resume, and Nana remembers it for later jobs."),
        ...asked.map((skill, index) =>
          h(
            "div",
            { class: "ask-skill" },
            h("label", {}, `Have you used ${skill}?`, h("select", { name: `${id}:skill${index}` }, h("option", { value: "" }, "Choose"), h("option", { value: "yes" }, "Yes"), h("option", { value: "no" }, "No"))),
            h("label", {}, "Where and for what? Optional. Goes on the resume as you write it.", h("input", { name: `${id}:detail${index}`, maxlength: "300" })),
          ),
        ),
        button("Save and refine the resume", send, true),
      );
    };

    const answerBox = (question: RunQuestion, index: number): HTMLElement => {
      const name = `${id}:answer${index}`;
      const start = question.suggestion ?? "";
      if (question.kind === "checkboxes" && question.options.length) {
        const chosen = new Set(start.split("\n"));
        return h("select", { name, multiple: "", size: String(Math.min(6, question.options.length)) }, ...question.options.map((option) => h("option", { value: option, ...(chosen.has(option) ? { selected: "" } : {}) }, option)));
      }
      if (question.options.length) {
        return h("select", { name }, h("option", { value: "" }, "Choose"), ...question.options.map((option) => h("option", { value: option, ...(option === start ? { selected: "" } : {}) }, option)));
      }
      if (question.kind === "textarea" || start.length > 80) return h("textarea", { name, rows: "4", maxlength: "5000" }, start);
      return h("input", { name, maxlength: "5000", value: start });
    };

    const questions = () => {
      if (!job.questions.length) return null;
      const send = async () => {
        const answers = job.questions.map((question, index) => {
          const box = node.querySelector<Field>(`[name="${CSS.escape(`${id}:answer${index}`)}"]`)!;
          const answer = box instanceof HTMLSelectElement && box.multiple ? [...box.selectedOptions].map((option) => option.value).join("\n") : box.value.trim();
          const keep = node.querySelector<HTMLInputElement>(`[name="${CSS.escape(`${id}:keep${index}`)}"]`)!.checked;
          return { question, answer, remember: !keep ? ("no" as const) : question.companyOnly ? ("company" as const) : ("global" as const) };
        });
        const open = answers.find((item) => item.question.required && !item.answer);
        if (open) throw new Error(`Please answer "${open.question.text}".`);
        return act.answerForm(job, answers.filter((item) => item.answer).map(({ question, answer, remember }) => ({ askId: question.id, answer, remember })));
      };
      return h(
        "div",
        { class: "ask" },
        h("p", {}, "The form asks this. Check every answer, also the suggested ones. Nothing is typed into the form until you confirm."),
        ...job.questions.map((question, index) =>
          h(
            "div",
            { class: "ask-question" },
            h("label", {}, `${question.text}${question.required ? "" : " (optional)"}`, answerBox(question, index)),
            h("span", { class: "muted small" }, question.reason),
            h(
              "label",
              { class: "inline small" },
              h("input", { type: "checkbox", name: `${id}:keep${index}`, checked: "" }),
              question.companyOnly ? `Remember for other jobs at ${job.company}` : question.sensitive ? "Remember, but ask me each time before using it" : "Remember for other jobs",
            ),
          ),
        ),
        button("Confirm and fill the form", send, true),
      );
    };

    const email = () => {
      const mail = job.email;
      if (!mail) return job.emailNote ? h("p", { class: "muted small" }, `Email: ${job.emailNote}`) : null;
      const title = { sent: `Email to ${mail.to}: you marked it as sent`, skipped: "Email: skipped", draft: mail.to ? `Email to ${mail.to}: ready for you to check and send` : "Email: written, but it needs an address" }[mail.status];
      const box = h("details", { class: "email", "data-email": "" }, h("summary", {}, title));
      if (mail.status !== "draft") {
        box.append(h("p", { class: "small" }, h("strong", {}, mail.subject)), h("pre", { class: "mail-body" }, mail.body));
        return box;
      }
      const typed = () => ({ to: value("to"), subject: value("subject"), body: value("body") });
      const same = (now: { to: string; subject: string; body: string }) => now.to === mail.to && now.subject === mail.subject.trim() && now.body === mail.body.trim();
      const save = () => act.saveEmail(job, typed());
      const people = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${job.company} recruiter`)}`;
      box.append(
        mail.to
          ? h("p", { class: mail.verified ? "muted small" : "small warn" }, `${mail.evidence ? `Address from: ${mail.evidence}` : "Your own address."}${mail.verified ? "" : " This address is not on the company's own domain, so check that it is genuine before you write to it."}`)
          : h("p", { class: "small" }, "Nana found no hiring address for this company. ", link(people, "Look for a recruiter on LinkedIn"), ", or type an address you know."),
        ...(job.emailNote && !mail.to ? [h("p", { class: "muted small" }, job.emailNote)] : []),
        h("label", {}, "To", h("input", { name: `${id}:to`, type: "email", value: mail.to, maxlength: "254" })),
        h("label", {}, "Subject", h("input", { name: `${id}:subject`, value: mail.subject, maxlength: "200" })),
        h("label", {}, "Message", h("textarea", { name: `${id}:body`, rows: "12", maxlength: "10000" }, mail.body)),
        h("p", { class: "muted small" }, "You send it from your own account. The email file already has the resume attached: open it in Outlook and press Send. Gmail opens with the text filled in, but no website can attach a file there, so attach the downloaded resume yourself."),
        h(
          "div",
          { class: "actions" },
          button("Email file with resume", async () => {
            const run = same(typed()) ? undefined : await save();
            await downloadFrom(job, "email/file", "application-email.eml");
            return run;
          }, true),
          button("Open in Gmail", async () => {
            const now = typed();
            window.open(gmailDraft(now), "_blank", "noopener,noreferrer"); // first, while the browser still counts it as your click
            await downloadFrom(job, "resume", "resume.pdf");
            return same(now) ? undefined : save();
          }),
          button("Save changes", save),
          button("I sent it", async () => {
            if (!same(typed())) await save();
            return act.emailSent(job);
          }),
        ),
      );
      return box;
    };

    const score = () => {
      const ats = job.ats;
      const now = ats?.score ?? ats?.before ?? null;
      if (!ats || now === null) return null;
      const before = ats.score !== null && ats.before !== null && ats.before !== ats.score ? ` It was ${ats.before} before.` : "";
      return h("span", { class: "small" }, `Resume match for this job: ${now} of 100.${before}${ats.missing.length ? ` Not on your resume: ${ats.missing.join(", ")}.` : ""}`);
    };

    const prepared = job.state === "prepared";
    const mayFinish = ["ready_to_submit", "manual_required", "needs_input", "ready_to_apply"].includes(job.applicationStatus ?? "");
    const parts = [
      h("strong", {}, href ? link(href, job.title) : job.title),
      ` ${job.company}${job.fitScore === null ? "" : `, job match ${job.fitScore}`}`,
      h("span", { class: "run-state" }, state.text),
      job.reason ? h("span", { class: "muted small" }, job.reason) : null,
      score(),
      skills(),
      questions(),
      prepared
        ? h(
            "div",
            { class: "actions" },
            button("Download resume", () => downloadFrom(job, "resume", "resume.pdf")),
            mayFinish ? button("I submitted this application", () => act.submitted(job)) : null,
          )
        : null,
      email(),
      problem,
    ];
    node.append(...parts.filter((part): part is HTMLElement | string => part !== null));
    node.addEventListener("input", (event) => ((event.target as HTMLElement).dataset.typed = "1"));
    return node;
  };

  /** Draws the jobs into a list, keeping cards that did not change and anything half typed in those that did. */
  return (list: HTMLElement, jobs: readonly RunJob[]): void => {
    const nodes = jobs.map((job) => {
      const id = `${job.runId}:${job.position}`;
      const seen = JSON.stringify(job);
      const old = cards.get(id);
      if (old?.seen === seen) return old.node;
      const node = card(job);
      if (old) {
        for (const field of old.node.querySelectorAll<Field>("[data-typed]")) {
          const twin = node.querySelector<Field>(`[name="${CSS.escape(field.name)}"]`);
          if (!twin) continue;
          if (field instanceof HTMLInputElement && twin instanceof HTMLInputElement && field.type === "checkbox") twin.checked = field.checked;
          else twin.value = field.value;
          twin.dataset.typed = "1";
        }
        const open = old.node.querySelector<HTMLDetailsElement>("[data-email]")?.open;
        const email = node.querySelector<HTMLDetailsElement>("[data-email]");
        if (open && email) email.open = true;
      }
      cards.set(id, { seen, node });
      return node;
    });
    if (list.children.length !== nodes.length || nodes.some((node, index) => list.children[index] !== node)) {
      // Swap only what differs: moving a card that did not change would take the cursor out of its boxes.
      nodes.forEach((node, index) => {
        const there = list.children[index];
        if (there === node) return;
        if (there) there.replaceWith(node);
        else list.append(node);
      });
      while (list.children.length > nodes.length) list.lastElementChild!.remove();
    }
  };
}
