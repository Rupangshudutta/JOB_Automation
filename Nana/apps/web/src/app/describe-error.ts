import { HttpErrorResponse } from '@angular/common/http';

/** Turns an HTTP failure into one sentence that says what to do next. */
export function describeError(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Cannot reach the Nana API. Start it with "npm run dev" in apps/api.';
    const message = (error.error as { message?: unknown } | null)?.message;
    if (typeof message === 'string') return message;
    return `The API answered ${error.status}.`;
  }
  return 'Something went wrong.';
}
