import { useRef, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, Check, ChevronDown, FileCode2, Info, ShieldCheck } from "lucide-react";
import { DoNotRetry, SecretTracker, useSecrets } from "@/components/home/easter-eggs";
import { burst, CountUp, Reveal, ScrollProgress, tilt } from "@/components/home/effects";
import { HeroScene } from "@/components/home/hero-scene";
import { DataFlow, FeatureArt, StepArt, type Feature } from "@/components/home/illustrations";
import { InstallTerminal } from "@/components/home/install-terminal";
import { LiquidLink } from "@/components/home/liquid-link";
import { RetryPlayground } from "@/components/home/retry-playground";
import "@/components/home/home.css";
import { Command } from "@/components/command";
import { Button } from "@/components/ui/button";
import { useAuthState } from "@/lib/auth-context";
import { LoginCommand } from "@/components/login-command";
import { INSTALL } from "@/lib/tool";

const FEATURES = [
  ["Stress test", "Send up to 1,000 requests, 50 at a time, and see response times and status codes."],
  ["Retry check", "Make one service fail and count how many calls each of the others really makes."],
  ["Fault injection", "Have a service return 503 or answer slowly, without changing your code."],
  ["Service graph", "See who calls whom and where each retry policy is, with the file and line behind it."],
  ["Simulation", "Replay failures with a fixed seed and compare a safer policy with your current one."],
  ["Security and reports", "See risky Compose settings, and download what was found and measured as JSON."],
] as const satisfies readonly (readonly [Feature, string])[];

const PRIVACY = [
  "Testing and source analysis run on your own computer, in Docker. CascadeGraph's server never runs your code.",
  "The tool does not send your source code, request paths, headers, bodies or environment values.",
  "Your account receives service names and calls, retry settings, security findings with file names, line numbers and function names, call counts, status codes and timings. Only your account can open them, and they are removed after 24 hours.",
  "Nothing is connected until you enter your terminal's code. The code works once and expires after 10 minutes. A connection lasts up to 6 hours, and you can disconnect it sooner from this website.",
] as const;

const INPUTS = [
  "Python retries written with Tenacity or urllib3 / requests",
  "Istio VirtualService retry and timeout settings",
  "Docker Compose services, plus a cascadegraph.yaml file that says who calls whom",
  "A few serious Compose security settings",
] as const;

const LIMITS = [
  "The tool builds and runs your project on your computer, so use it only on code you trust.",
  "Uploading source for analysis is a separate, optional step. Uploaded code is read, never run.",
  "Results are evidence under stated conditions, not a production safety guarantee.",
  "AI-assisted extraction is optional and off by default. It sends source excerpts to a model provider only when you turn it on.",
] as const;

/** One failing request as it travels through three layers of callers. */
const LAYERS = [
  ["1", "user request"],
  ["3", "first layer tries 3 times"],
  ["9", "second layer tries each 3 times"],
  ["27", "calls hit the failing service"],
] as const;

function AccountLink() {
  const { available, signedIn } = useAuthState();
  if (!available || signedIn) {
    return (
      <LiquidLink href={available ? "/workspace" : "/"} testId="link-home-open">Open the workbench <ArrowRight className="h-4 w-4" aria-hidden /></LiquidLink>
    );
  }
  return <LiquidLink href="/sign-in" testId="link-home-sign-in">Sign in <ArrowRight className="h-4 w-4" aria-hidden /></LiquidLink>;
}

/** One setup step: a numbered stop on the trail, its command or button, and a drawing. */
function Step({ number, title, children }: { number: 1 | 2 | 3; title: string; children: React.ReactNode }) {
  return (
    <li className="cg-step relative grid grid-cols-[44px_minmax(0,1fr)] gap-3 sm:gap-4">
      <span className="num relative flex h-11 w-11 items-center justify-center rounded-full bg-primary text-base font-semibold text-primary-foreground shadow-[0_0_0_6px_hsl(var(--primary)/.15)]" aria-hidden>{number}</span>
      <div {...tilt} className="cg-card flex min-w-0 gap-5 rounded-2xl border border-card-border bg-card p-5">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{title}</h3>
          <div className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
        </div>
        <StepArt step={number} />
      </div>
    </li>
  );
}

/** Ticks off the setup steps this visitor has copied. */
function SetupProgress({ installed, loggedIn }: { installed: boolean; loggedIn: boolean }) {
  const steps = [["Copy install", installed], ["Copy cg login", loggedIn]] as const;
  const done = steps.filter(([, ok]) => ok).length;
  return (
    <div className="mx-auto mt-[min(1.5rem,3vh)] w-full max-w-[420px]">
      <div className="h-2 overflow-hidden rounded-full bg-black/30" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={3} aria-valuenow={done}>
        <div className="h-full rounded-full bg-[#FFD666] transition-all duration-700" style={{ width: `${Math.max(4, (done / 3) * 100)}%` }} />
      </div>
      <ol className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs font-semibold">
        {steps.map(([label, ok], index) => (
          <li key={label} className={`flex items-center gap-1 ${ok ? "text-[#FFD666]" : "text-white/80"}`}>
            {ok ? <Check className="cg-pop h-3.5 w-3.5" aria-label="Done" /> : <span className="num">{index + 1}</span>}{label}
          </li>
        ))}
        <li><a href="#home-how" className="text-white/80 underline underline-offset-2 hover:text-white"><span className="num">3</span> Enter your code</a></li>
      </ol>
    </div>
  );
}

export default function HomePage() {
  const { found, message, unlock } = useSecrets();
  const { available, signedIn } = useAuthState();
  const [installed, setInstalled] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);
  const taps = useRef(0);

  const tapWordmark = (x: number, y: number) => {
    taps.current += 1;
    const step = taps.current % 5;
    burst(x, y, step ? 3 ** (step - 1) : 90, step ? [] : ["1", "3", "9", "27"]);
    if (!step) unlock("logo");
  };

  return (
    <div className="min-h-[100dvh] bg-background" data-testid="page-home">
      <ScrollProgress />
      <header className="cg-hero-header absolute inset-x-0 top-0 z-10 px-3 pt-3 text-white">
        <div className="cg-nav mx-auto flex w-full max-w-[1100px] items-center justify-between gap-2.5 rounded-full py-2 pl-3 pr-2">
          <span className="flex min-w-0 items-center gap-2.5">
            <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="cg-logo h-10 w-10 shrink-0" />
            <span className="font-display hidden text-[20px] font-bold min-[420px]:inline">CascadeGraph</span>
          </span>
          <AccountLink />
        </div>
      </header>
      <main>
        <section className="cg-hero flex min-h-[100dvh] flex-col items-center justify-center px-5 pb-16 pt-24 text-center">
          <div className="cg-floor" aria-hidden />
          <HeroScene />
          <span className="cg-blob -left-40 -top-40 [--blob:#ff7a59]" aria-hidden />
          <span className="cg-blob -bottom-48 -right-36 [--blob:#ff2d8a]" aria-hidden />
          <svg className="cg-wave" viewBox="0 0 1200 70" preserveAspectRatio="none" aria-hidden>
            <path fill="rgba(255,255,255,.14)" d="M0 35 Q150 0 300 35 T600 35 T900 35 T1200 35 V70 H0Z" />
            <path fill="rgba(19,18,21,.22)" d="M0 48 Q150 70 300 48 T600 48 T900 48 T1200 48 V70 H0Z" />
          </svg>
          <button type="button" className="cg-wordmark" onClick={(event) => tapWordmark(event.clientX, event.clientY)}>CascadeGraph</button>
          <p className="font-editorial mt-[min(0.75rem,1.5vh)] text-white/85">Retry testing for backend and platform engineers</p>
          <h1 className="font-display mx-auto mt-2 max-w-[640px] text-2xl leading-tight sm:text-4xl">See where your retries multiply, before production does.</h1>
          <p className="mx-auto mt-4 max-w-[620px] leading-relaxed text-white/90">
            Stress your services, make one fail, and count the retries that really happen. Testing runs on your own machine, which keeps your project secure: it is not shared with anyone.
          </p>
          <h2 className="mt-[min(2rem,3.5vh)] text-[11px] font-bold uppercase tracking-[0.16em] text-[#FFD666]">Install with Homebrew</h2>
          <div className="mx-auto mt-3 w-full max-w-[640px]"><InstallTerminal text={INSTALL} onCopy={() => setInstalled(true)} /></div>
          <SetupProgress installed={installed} loggedIn={loggedIn} />
          <p className="mt-3 text-xs text-white/80">For macOS with Docker Desktop. No account is needed to install.</p>
          <a href="#home-how" className="cg-scroll-cue" aria-label="Scroll to how it works"><ChevronDown className="h-6 w-6" aria-hidden /></a>
        </section>

        <div className="mx-auto w-full max-w-[1000px] space-y-14 px-5 pb-16 pt-14">

        <Reveal>
        <section aria-labelledby="home-how">
          <h2 id="home-how" className="font-display scroll-mt-6 text-2xl font-bold">How it works</h2>
          <ol className="mt-6 grid gap-5">
            <Step number={1} title="Install the tool">
              <p>Copy this Homebrew command and run it in your terminal.</p>
              <Command text={INSTALL} testId="text-how-install" onCopy={() => setInstalled(true)} />
            </Step>
            <Step number={2} title="Log in from your project folder">
              <p>Run this in your project folder. The tool asks before it starts anything, then shows a 12-character code.</p>
              <LoginCommand testId="text-login-command" onCopy={() => setLoggedIn(true)} />
            </Step>
            <Step number={3} title="Sign in and enter the code">
              <p>This connects your computer to your account. Then start tests from the browser and read the results there.</p>
              <div className="flex flex-wrap gap-2">
                {available && !signedIn && (
                  <Button asChild size="sm" className="rounded-full">
                    <Link href="/sign-in" data-testid="link-how-sign-in">Sign in</Link>
                  </Button>
                )}
                <Button asChild variant="outline" size="sm" className="rounded-full">
                  <Link href="/connect" data-testid="link-home-connect">Enter your code <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
                </Button>
              </div>
            </Step>
          </ol>
        </section>
        </Reveal>

        <Reveal>
        <section aria-labelledby="home-secure" className="rounded-3xl border border-primary/30 bg-primary/5 p-5 sm:p-6">
          <h2 id="home-secure" className="font-display flex items-center gap-2 text-xl"><ShieldCheck className="h-5 w-5 text-primary" aria-hidden />Your project stays on your machine</h2>
          <DataFlow />
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
            {PRIVACY.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </section>
        </Reveal>

        <Reveal>
        <section aria-labelledby="home-provides">
          <h2 id="home-provides" className="font-display text-xl">What you get</h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-2">
            {FEATURES.map(([title, body]) => (
              <li key={title} {...tilt} className="cg-card rounded-2xl border border-card-border bg-card p-5">
                <FeatureArt feature={title} />
                <h3 className="mt-3 font-medium">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ul>
        </section>
        </Reveal>

        <Reveal>
        <section aria-labelledby="home-why">
          <h2 id="home-why" className="font-display text-xl">Why it matters</h2>
          <p className="mt-2 max-w-[620px] text-muted-foreground">
            When every layer retries on its own, the attempts multiply, and the extra load lands on a service that is already struggling.
          </p>
          <div className="relative mt-5">
            <span className="absolute inset-x-6 top-1/2 hidden -translate-y-1/2 sm:block" aria-hidden><span className="cg-trail" /></span>
            <ol className="grid gap-3 sm:grid-cols-4 sm:gap-6">
              {LAYERS.map(([count, label], index) => (
                <li key={count} {...tilt} className={`cg-card rounded-2xl border px-4 py-4 ${index === LAYERS.length - 1 ? "border-primary/50" : "border-card-border"} bg-card`}>
                  <span className="num block text-3xl font-semibold"><CountUp to={Number(count)} /></span>
                  <span className="mt-1 block text-sm text-muted-foreground">{label}</span>
                  <span className="mt-3 flex flex-wrap gap-[3px]" aria-hidden>
                    {Array.from({ length: Number(count) }, (_, dot) => <span key={dot} className="cg-dot" />)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <RetryPlayground />
        </section>
        </Reveal>

        <Reveal className="grid gap-4 sm:grid-cols-2">
          {([
            ["home-reads", "What source analysis reads", FileCode2, INPUTS],
            ["home-limits", "Good to know", Info, LIMITS],
          ] as const).map(([id, title, Icon, items]) => (
            <section key={id} aria-labelledby={id} className="rounded-2xl border border-card-border bg-card p-5">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary" aria-hidden><Icon className="h-5 w-5" /></span>
              <h2 id={id} className="font-display mt-3 text-xl">{title}</h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-muted-foreground">
                {items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </section>
          ))}
        </Reveal>
        <DoNotRetry onTrip={() => unlock("breaker")} />
        </div>
      </main>
      <SecretTracker found={found} message={message} />
    </div>
  );
}
