import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "wouter";
import { ArrowLeft, Download, Laptop, Network } from "lucide-react";
import { HandleSSOCallback, SignIn, SignUp } from "@clerk/react";
import { useAuthState } from "@/lib/auth-context";
import { GitHubSignIn } from "@/components/github-sign-in";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const embeddedAppearance = {
  elements: {
    cardBox: "bg-[#FBFBF9] w-[440px] max-w-full !rounded-none !border-0 !shadow-none",
    socialButtons: "cg-social-providers !flex !flex-col !gap-2",
  },
};

function AccountCard({ children }: { children: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  const [socialGroup, setSocialGroup] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const root = card.current;
    if (!root) return;
    // Clerk mounts its UI asynchronously and replaces it between auth steps.
    // Portal into its named social section, never into a separate footer.
    const sync = () => setSocialGroup(root.querySelector<HTMLElement>(".cg-social-providers"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={card} className="mx-auto w-[440px] max-w-full overflow-hidden rounded-3xl border border-[#E4E4E6] bg-[#FBFBF9] shadow-[0_18px_40px_-24px_rgba(19,18,21,0.35)]">
      {children}
      {socialGroup && createPortal(<GitHubSignIn />, socialGroup)}
    </div>
  );
}

function AuthLoading() {
  return <div role="status" className="flex min-h-72 items-center justify-center p-8 text-sm text-muted-foreground">Loading sign-in options…</div>;
}

const POINTS = [
  [Network, "See where your retries multiply"],
  [Laptop, "Tests run on your own machine"],
  [Download, "Download what was found as JSON"],
] as const;

/** One request fanning out through two services, and what an account is for. */
function AuthArt() {
  return (
    <div className="hidden max-w-[380px] lg:block">
      <svg viewBox="0 0 320 170" className="w-full text-muted-foreground" aria-hidden>
        <path d="M40 85 L130 40 M40 85 L130 130 M174 40 L269 18 M174 40 L269 62 M174 130 L269 108 M174 130 L269 152" stroke="currentColor" strokeWidth="1.2" strokeDasharray="5 4" className="edge-flow" fill="none" />
        <circle cx="40" cy="85" r="18" fill="hsl(var(--primary))" />
        {[40, 130].map((y) => <rect key={y} x="130" y={y - 16} width="44" height="32" rx="12" fill="hsl(var(--primary) / .15)" stroke="hsl(var(--primary))" />)}
        {[18, 62, 108, 152].map((y) => <circle key={y} cx="280" cy={y} r="11" fill="hsl(var(--card))" stroke="currentColor" />)}
      </svg>
      <ul className="mt-6 space-y-3">
        {POINTS.map(([Icon, text]) => (
          <li key={text} className="flex items-center gap-3 text-sm">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary" aria-hidden><Icon className="h-4 w-4" /></span>
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AuthFrame({ eyebrow, children }: { eyebrow: string; children: ReactNode }) {
  return (
    <div className="grid-paper flex min-h-[100dvh] flex-col bg-background px-4 py-6">
      <div className="mx-auto flex w-full max-w-[1100px] items-center justify-between">
        <Link href="/" className="flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-primary" data-testid="link-auth-home">
          <ArrowLeft className="h-4 w-4" /> Back to home
        </Link>
        <span className="font-display text-[15px]">CascadeGraph</span>
      </div>
      <div className="flex flex-1 items-center justify-center gap-16 py-10">
        <AuthArt />
        <div className="flex w-full max-w-[440px] flex-col items-center gap-5">
        <p className="font-editorial text-[15px] text-muted-foreground">{eyebrow}</p>
        <div className="rise w-full">{children}</div>
        <p className="max-w-[440px] text-center text-xs leading-relaxed text-muted-foreground">
          Your analyses are saved to your account and expire after 24 hours.
          Export any report you want to keep.
        </p>
        </div>
      </div>
    </div>
  );
}

function Unavailable() {
  return (
    <div className="mx-auto w-[440px] max-w-full rounded-xl border border-card-border bg-card p-7" data-testid="status-auth-unavailable">
      <h1 className="font-display text-xl">Sign-in is not configured here</h1>
      <p className="mt-2 text-muted-foreground">
        This environment has no authentication key, so accounts are unavailable. The workbench still runs as an anonymous browser session; your analyses stay tied to this browser.
      </p>
      <Link href="/" className="mt-5 inline-flex rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground" data-testid="link-auth-unavailable-home">
        Continue without an account
      </Link>
    </div>
  );
}

export function SignInPage() {
  const { available } = useAuthState();
  return (
    <AuthFrame eyebrow="evidence first, conclusions second">
      {available ? <AccountCard><SignIn fallback={<AuthLoading />} appearance={embeddedAppearance} routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} /></AccountCard> : <Unavailable />}
    </AuthFrame>
  );
}

export function SignUpPage() {
  const { available } = useAuthState();
  return (
    <AuthFrame eyebrow="keep your analyses with your account">
      {available ? <AccountCard><SignUp fallback={<AuthLoading />} appearance={embeddedAppearance} routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} /></AccountCard> : <Unavailable />}
    </AuthFrame>
  );
}

export function AuthCallbackPage() {
  const { available } = useAuthState();
  const [, navigate] = useLocation();
  return (
    <AuthFrame eyebrow="Completing your secure sign-in">
      {available ? <HandleSSOCallback
        navigateToApp={({ session, decorateUrl }) => {
          const target = decorateUrl(`${basePath}${session?.currentTask ? "/sign-in" : "/workspace"}`);
          if (target.startsWith("http")) window.location.assign(target);
          else navigate(basePath && target.startsWith(basePath) ? target.slice(basePath.length) || "/" : target);
        }}
        navigateToSignIn={() => navigate("/sign-in")}
        navigateToSignUp={() => navigate("/sign-up")}
      /> : <Unavailable />}
    </AuthFrame>
  );
}
