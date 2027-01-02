import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { BookOpen, FileText, FlaskConical, GitCompare, Home, Network, ShieldAlert, SlidersHorizontal, Gauge, Plug, Menu, X, LogOut, Moon, Settings, Sun } from "lucide-react";
import { useAuthState } from "@/lib/auth-context";
import { useWorkbenchTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { errorMessage, readSelection, type Selection } from "@/lib/workspace";

function AccountFooter({ theme }: { theme: ReturnType<typeof useWorkbenchTheme> }) {
  const auth = useAuthState();
  const [location] = useLocation();
  const settingsActive = location === "/settings" || location.startsWith("/settings/");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSignOut = async () => {
    setPending(true);
    setError(null);
    try {
      await auth.signOut();
    } catch (e) {
      setError(errorMessage(e));
      setPending(false);
    }
  };
  return (
    <div className="mt-auto border-t border-sidebar-border px-3 py-3 text-[12.5px]" data-testid="section-account">
      {auth.ready && auth.signedIn && (
        <div className="px-2.5 pb-2 min-w-0">
          {auth.displayName && <div className="truncate text-sidebar-foreground" data-testid="text-account-name">{auth.displayName}</div>}
          {auth.email && <div className="truncate font-editorial text-sidebar-foreground/60" data-testid="text-account-email">{auth.email}</div>}
        </div>
      )}
      <button type="button" onClick={theme.toggle} data-testid="button-theme"
        className="mb-1 flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-primary focus-visible:text-sidebar-primary">
        {theme.dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}{theme.dark ? "Light mode" : "Dark mode"}
      </button>
      <Link href="/settings" aria-current={settingsActive ? "page" : undefined} data-testid="link-nav-settings"
        className={cn("mb-1 flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-primary focus-visible:text-sidebar-primary",
          settingsActive ? "bg-sidebar-accent text-sidebar-primary" : "text-sidebar-foreground/80")}>
        <Settings className="h-4 w-4" />Settings
      </Link>
      {!auth.available ? (
        <p className="px-2.5 py-1.5 text-sidebar-foreground/60" data-testid="text-auth-unavailable">
          Sign-in unavailable in this environment. Working as an anonymous browser session.
        </p>
      ) : !auth.ready ? (
        <div className="mx-2.5 my-2 h-4 w-32 animate-pulse rounded bg-sidebar-accent" aria-label="Loading account" />
      ) : (
        // With sign-in on, the shell only renders for a signed-in account.
        <>
          <button type="button" onClick={onSignOut} disabled={pending}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-primary focus-visible:text-sidebar-primary disabled:opacity-60"
            data-testid="button-sign-out">
            <LogOut className="h-4 w-4" />{pending ? "Signing out" : "Sign out"}
          </button>
          {error && <p role="alert" className="px-2.5 pt-1.5 text-sidebar-primary" data-testid="text-sign-out-error">{error}</p>}
        </>
      )}
    </div>
  );
}

// The same solid red as the homepage's Sign in button, in light and dark mode alike.
const BRAND = "flex items-center rounded-full bg-[#E6002B] text-white shadow-[0_10px_22px_-10px_rgba(230,0,43,0.7),inset_0_1px_0_rgba(255,255,255,0.35)]";

function BrandLogo({ className }: { className: string }) {
  return <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className={cn("shrink-0 rounded-[10px] border-2 border-white", className)} />;
}

function useSelection(): Selection {
  const [sel, setSel] = useState<Selection>(readSelection);
  useEffect(() => {
    const h = () => setSel(readSelection());
    window.addEventListener("cg-selection", h);
    window.addEventListener("storage", h);
    return () => { window.removeEventListener("cg-selection", h); window.removeEventListener("storage", h); };
  }, []);
  return sel;
}

export function Shell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const sel = useSelection();
  const [open, setOpen] = useState(false);
  const navigationId = useId();
  const compactNavigation = useRef<HTMLDivElement>(null);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const auth = useAuthState();
  const theme = useWorkbenchTheme();
  const homeHref = auth.signedIn ? "/workspace" : "/";
  useEffect(() => setOpen(false), [location]);
  useEffect(() => {
    if (!open) return;
    const container = compactNavigation.current!;
    const toggle = navigationToggle.current!;
    const desktop = window.matchMedia("(min-width: 768px)");
    const links = () => Array.from(container.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")).filter((el) => el !== toggle);
    // The close toggle stays in the focus loop alongside the enabled links.
    const focusable = () => [toggle, ...links()];
    const focusFirstLink = () => (links()[0] ?? toggle).focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      } else if (event.key === "Tab") {
        const targets = focusable();
        const index = targets.indexOf(document.activeElement as HTMLElement);
        if (index === -1 || (!event.shiftKey && index === targets.length - 1) || (event.shiftKey && index === 0)) {
          event.preventDefault();
          (event.shiftKey ? targets[targets.length - 1] : targets[0]).focus();
        }
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!container.contains(event.target as Node)) focusFirstLink();
    };
    const onResize = () => {
      if (desktop.matches) setOpen(false);
    };
    focusFirstLink();
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    desktop.addEventListener("change", onResize);
    onResize();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      desktop.removeEventListener("change", onResize);
      // Never return focus to the hidden compact toggle on a desktop resize.
      if (!desktop.matches) toggle.focus();
    };
  }, [open]);
  const a = sel.analysisId;
  const s = sel.simulationId;
  const items: { href: string | null; label: string; icon: typeof Home; match: string; hint?: string }[] = [
    { href: homeHref, label: "Overview", icon: Home, match: "/" },
    { href: "/connect", label: "Connect computer", icon: Plug, match: "/connect" },
    { href: a ? `/measure/${a}` : null, label: "Measure", icon: Gauge, match: "/measure", hint: "select an analysis" },
    { href: a ? `/analyses/${a}` : null, label: "Service graph", icon: Network, match: "/analyses", hint: "select an analysis" },
    { href: a ? `/policies/${a}` : null, label: "Policies", icon: SlidersHorizontal, match: "/policies", hint: "select an analysis" },
    { href: a ? `/security/${a}` : null, label: "Security", icon: ShieldAlert, match: "/security", hint: "select an analysis" },
    { href: a ? `/simulation/${a}` : null, label: "Simulation", icon: FlaskConical, match: "/simulation", hint: "select an analysis" },
    { href: s ? `/comparison/${s}` : null, label: "Comparison", icon: GitCompare, match: "/comparison", hint: "run a simulation" },
    { href: a ? `/reports/${a}` : null, label: "Report", icon: FileText, match: "/reports", hint: "select an analysis" },
    { href: "/help", label: "Scope & limits", icon: BookOpen, match: "/help" },
  ];
  const nav = (
    <nav aria-label="Workspace" className="flex flex-col gap-0.5 px-3">
      <div className="px-2.5 pb-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-sidebar-foreground/55">Workflow</div>
      {items.map((it) => {
        const active = it.match === "/" ? location === "/" || location === "/workspace" : location.startsWith(it.match);
        const Icon = it.icon;
        const inner = (
          <>
            <Icon className="h-4 w-4" />
            <span className="flex-1">{it.label}</span>
          </>
        );
        if (!it.href) {
          return (
            <span key={it.label} aria-disabled="true" title={it.hint} className="flex cursor-not-allowed items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground/45 transition-colors hover:text-sidebar-primary" data-testid={`link-nav-${it.match.replace("/", "") || "home"}`}>
              {inner}
            </span>
          );
        }
        return (
          <Link key={it.label} href={it.href} data-testid={`link-nav-${it.match.replace("/", "") || "home"}`} aria-current={active ? "page" : undefined}
            className={cn("relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors duration-150 hover:text-sidebar-primary focus-visible:text-sidebar-primary active:text-sidebar-primary",
              active ? "bg-sidebar-accent text-sidebar-primary" : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60")}>
            {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-sidebar-primary" />}
            {inner}
          </Link>
        );
      })}
    </nav>
  );
  const side = (
    <div className="flex h-full flex-col overflow-y-auto bg-sidebar text-sidebar-foreground md:rounded-r-3xl">
      <Link href={homeHref} className={cn(BRAND, "mx-3 my-4 gap-2.5 py-2 pl-2.5 pr-3 focus-visible:!outline-white")} data-testid="link-brand">
        <BrandLogo className="h-9 w-9" />
        <div className="min-w-0">
          <div className="font-display text-[16px] font-bold leading-none">CascadeGraph</div>
          <div className="font-editorial mt-1 text-[12px] leading-tight">retry-policy workbench</div>
        </div>
      </Link>
      {nav}
      <AccountFooter theme={theme} />
    </div>
  );
  return (
    <div className="min-h-[100dvh] bg-background md:grid md:grid-cols-[248px_1fr]">
      <a href="#workspace-content" inert={open} className="fixed left-4 top-4 z-50 -translate-y-24 rounded-md bg-primary px-4 py-2 text-primary-foreground shadow-lg focus:translate-y-0">Skip to content</a>
      <aside className="sticky top-0 hidden h-[100dvh] md:block">{side}</aside>
      <div ref={compactNavigation} className="md:hidden">
        <div className="flex items-center justify-between bg-sidebar px-4 py-1.5 text-sidebar-foreground">
          <span className={cn(BRAND, "h-9 gap-2 pl-1.5 pr-4")}>
            <BrandLogo className="h-6 w-6" />
            <span className="font-display text-[15px] font-bold">CascadeGraph</span>
          </span>
          <button ref={navigationToggle} onClick={() => setOpen(!open)} aria-label="Toggle navigation" aria-expanded={open} aria-controls={navigationId} data-testid="button-mobile-nav">{open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
        </div>
        <div id={navigationId} hidden={!open} className="fixed inset-x-0 top-12 bottom-0 z-40"
          onClick={event => { if ((event.target as HTMLElement).closest("a[href]")) setOpen(false); }}>
          {open && side}
        </div>
      </div>
      <main id="workspace-content" inert={open} tabIndex={-1} className="min-w-0 px-4 py-6 md:px-10 md:py-10"><div className="mx-auto max-w-[1320px] space-y-7">{children}</div></main>
    </div>
  );
}
