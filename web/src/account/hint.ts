/**
 * What this browser remembers about accounts, with nothing personal in it: whether to ask the server at the next visit.
 * It grants nothing. `leaving`: a sign-out the server has not confirmed. `unknown`: the browser stores nothing.
 */
export type Hint = "in" | "leaving" | "out" | "unknown";

export const HINT_KEY = "seneca.account";

export function readHint(): Hint {
  try {
    const value = localStorage.getItem(HINT_KEY);
    return value === "in" || value === "leaving" ? value : "out";
  } catch {
    return "unknown";
  }
}

export function writeHint(hint: "in" | "leaving" | "out"): void {
  try {
    if (hint === "out") localStorage.removeItem(HINT_KEY);
    else localStorage.setItem(HINT_KEY, hint);
  } catch {
    // Without storage the next visit starts as a guest, and Account still asks the server.
  }
}
