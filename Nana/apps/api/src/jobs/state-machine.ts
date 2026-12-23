/**
 * Where an application can go next (design section 11.2). The API is the only place
 * that changes applications.status, and it checks every change against this table.
 */
export const APPLICATION_STATUSES = [
  "pending_review",
  "approved",
  "rejected",
  "tailoring",
  "resume_review",
  "ready_to_apply",
  "filling",
  "needs_input",
  "ready_to_submit",
  "manual_required",
  "submitted",
  "interviewing",
  "closed",
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

const NEXT: Readonly<Record<ApplicationStatus, readonly ApplicationStatus[]>> = {
  pending_review: ["approved", "rejected"],
  approved: ["tailoring", "rejected"], // you can change your mind until work starts...
  rejected: ["approved"], // ...in both directions
  tailoring: ["resume_review"],
  resume_review: ["tailoring", "ready_to_apply"],
  ready_to_apply: ["filling", "submitted"], // "submitted": you applied yourself (LinkedIn, Naukri, other sites)
  filling: ["needs_input", "ready_to_submit", "manual_required"],
  needs_input: ["filling", "submitted"],
  ready_to_submit: ["submitted", "filling"], // "filling": fill the form again
  manual_required: ["submitted", "filling"],
  submitted: ["interviewing", "closed"],
  interviewing: ["closed"],
  closed: [],
};

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return (APPLICATION_STATUSES as readonly string[]).includes(value);
}

export function nextStatuses(from: ApplicationStatus): readonly ApplicationStatus[] {
  return NEXT[from];
}

export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return NEXT[from].includes(to);
}

/** null when the move is allowed, otherwise a sentence a person can act on. */
export function transitionError(from: ApplicationStatus, to: ApplicationStatus): string | null {
  if (canTransition(from, to)) return null;
  const options = NEXT[from];
  return options.length
    ? `Cannot move an application from ${from} to ${to}. From ${from} it can go to: ${options.join(", ")}.`
    : `Cannot move an application from ${from} to ${to}: ${from} is final.`;
}
