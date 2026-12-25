import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Lets the Job Finder site, and no other, talk to Nana from the visitor's browser.
 *
 * Any page open in the browser can send requests to 127.0.0.1. So /api/runs:
 *  - refuses a request whose Origin is not on the list (a browser always sends Origin on such calls);
 *  - refuses a Host that is not this computer, which stops a site that points its own name at 127.0.0.1
 *    ("DNS rebinding") from looking like Nana's own page.
 * The other routes get no CORS headers, so a website can neither read their answers nor send them JSON.
 */
export function siteAccess(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins);
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const host = (request.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
    const origin = request.headers.origin;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host) || (origin !== undefined && !allowed.has(origin))) {
      response.statusCode = 403;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ statusCode: 403, message: "This site may not use Nana. If it is yours, add its address to NANA_SITE_ORIGINS in Nana/.env." }));
      return;
    }
    if (origin !== undefined) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Expose-Headers", "Content-Disposition"); // the name of a downloaded resume
      response.setHeader("Vary", "Origin");
      if (request.method === "OPTIONS") {
        response.setHeader("Access-Control-Allow-Methods", "GET, POST");
        response.setHeader("Access-Control-Allow-Headers", "Content-Type");
        response.setHeader("Access-Control-Allow-Private-Network", "true"); // older Chrome asks before a public site reaches this computer
        response.setHeader("Access-Control-Max-Age", "600");
        response.statusCode = 204;
        response.end();
        return;
      }
    }
    next();
  };
}
