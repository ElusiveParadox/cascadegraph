import { useLayoutEffect, useState } from "react";

const KEY = "cg-theme";

/** The saved choice, or the system's preference until one is made. */
function preferred(): boolean {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved === "dark" || saved === "light") return saved === "dark";
  } catch {
    // Storage blocked: follow the system.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Softer corners and the light or dark theme for the workbench only. Both are
 * set on the document so that dialogs and toasts follow, and removed on leaving
 * so the homepage and sign-in pages keep their own look.
 */
export function useWorkbenchTheme() {
  const [dark, setDark] = useState(preferred);
  useLayoutEffect(() => {
    const root = document.documentElement.classList;
    root.add("cg-soft");
    root.toggle("dark", dark);
    return () => root.remove("cg-soft", "dark");
  }, [dark]);
  const toggle = () => {
    setDark(!dark);
    try {
      window.localStorage.setItem(KEY, dark ? "light" : "dark");
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  };
  return { dark, toggle };
}
