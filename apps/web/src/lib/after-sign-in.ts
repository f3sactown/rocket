"use client";

/**
 * The page a signed-out PAX was trying to open (a workout's link, say), so that signing in brings
 * them back to it. Google's sign-in and the email confirmation link both come back to Rocket's home
 * page, which on its own would leave them there, unable to find a workout that isn't listed yet.
 * Kept in localStorage, since an email's link can open in another tab, for an hour.
 */

const KEY = "rocket.after-sign-in";
const FOR_MS = 60 * 60 * 1000;
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/** The address shown now, if it's a page other than home. */
function here(): string | null {
  const path = window.location.pathname;
  const home = path === BASE || path === `${BASE}/`;
  return home ? null : path + window.location.search;
}

/** Remembers the page the sign-in form is shown on (home is never remembered). */
export function rememberPageForSignIn() {
  const path = here();
  if (!path) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    // Not kept: signing in stays on whichever page it ends on.
  }
}

/**
 * The page to go back to now that the PAX is signed in, once (it's forgotten as it's read), or
 * null: none remembered, over an hour old, or already showing.
 */
export function takePageAfterSignIn(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as {
      path?: string;
      at?: number;
    } | null;
    localStorage.removeItem(KEY);
    if (
      !saved?.path ||
      !saved.path.startsWith(`${BASE}/`) ||
      Date.now() - (saved.at ?? 0) > FOR_MS ||
      saved.path === here()
    )
      return null;
    return saved.path;
  } catch {
    return null;
  }
}
