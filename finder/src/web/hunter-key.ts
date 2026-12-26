/** The person's own Hunter.io key. It stays in this browser and leaves it only for a search. */
const KEY = "jobfinder.hunter";

export function hunterKey(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return ""; // storage is blocked
  }
}

/** An empty key forgets it. */
export function saveHunterKey(key: string): void {
  if (key) localStorage.setItem(KEY, key);
  else localStorage.removeItem(KEY);
}
