import { HttpErrorResponse } from '@angular/common/http';

/** Turns a failure into one sentence that says what happened. Our API always sends `{ error: "..." }`. */
export function describeError(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Nana could not be reached. Check your internet connection and try again.';
    const message = (error.error as { error?: unknown } | null)?.error;
    if (typeof message === 'string') return message;
    return `Something went wrong on our side (${error.status}). Please try again.`;
  }
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.';
}
