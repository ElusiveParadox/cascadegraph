import type { AuthState } from "./auth-context";

export type Access = "home" | "sign-in" | "workbench";

/**
 * Where a visitor goes. With sign-in off (local and CI) the workbench is open.
 * "/" shows the public homepage even while Clerk is loading, so a slow or blocked
 * sign-in service never leaves a blank page. Other pages wait behind the
 * workbench's loading state until the identity is known.
 */
export function accessFor(
  auth: Pick<AuthState, "available" | "ready" | "signedIn">,
  location: string,
): Access {
  if (!auth.available || (auth.ready && auth.signedIn)) return "workbench";
  if (location === "/") return "home";
  return auth.ready ? "sign-in" : "workbench";
}

/** Sign-in address that returns the visitor to the page they asked for. */
export function signInPath(basePath: string, location: string, search: string): string {
  const back = `${basePath}${location}${search ? `?${search}` : ""}`;
  return `/sign-in?redirect_url=${encodeURIComponent(back)}`;
}
