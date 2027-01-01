import { Link } from "wouter";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Command } from "@/components/command";
import { Button } from "@/components/ui/button";
import { useAuthState } from "@/lib/auth-context";
import { INSTALL, loginCommand } from "@/lib/tool";

const FEATURES = [
  ["Stress test", "Send up to 1,000 requests, 50 at a time, and see response times and status codes."],
  ["Retry check", "Make one service fail and count how many calls each of the others really makes."],
  ["Fault injection", "Have a service return 503 or answer slowly, without changing your code."],
  ["Service graph", "See who calls whom and where each retry policy is, with the file and line behind it."],
  ["Simulation", "Replay failures with a fixed seed and compare a safer policy with your current one."],
  ["Security and reports", "See risky Compose settings, and download what was found and measured as JSON."],
] as const;

const PRIVACY = [
  "Testing and source analysis run on your own computer, in Docker. CascadeGraph's server never runs your code.",
  "The tool does not send your source code, request paths, headers, bodies or environment values.",
  "Your account receives service names and calls, retry settings, security findings with file names, line numbers and function names, call counts, status codes and timings. Only your account can open them, and they are removed after 24 hours.",
  "Nothing is connected until you enter your terminal's code. The code works once and expires after 10 minutes, and you can disconnect at any time.",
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
      <Button asChild variant="outline" size="sm">
        <Link href={available ? "/workspace" : "/"} data-testid="link-home-open">Open the workbench <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
      </Button>
    );
  }
  return (
    <Button asChild variant="ghost" size="sm">
      <Link href="/sign-in" data-testid="link-home-sign-in">Sign in</Link>
    </Button>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className="min-w-0 rounded-lg border border-card-border bg-card p-5">
      <h3 className="font-medium"><span className="num mr-2 text-primary">{number}</span>{title}</h3>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </li>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-[100dvh] bg-background" data-testid="page-home">
      <header className="mx-auto flex w-full max-w-[1000px] items-center justify-between gap-2.5 px-5 py-5">
        <span className="flex items-center gap-2.5">
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="h-7 w-7" />
          <span className="font-display text-[16px]">CascadeGraph</span>
        </span>
        <AccountLink />
      </header>
      <main className="mx-auto w-full max-w-[1000px] space-y-14 px-5 pb-16">
        <section className="grid-paper rise rounded-xl border border-card-border px-6 py-12 text-center sm:px-10">
          <p className="font-editorial text-muted-foreground">Retry testing for backend and platform engineers</p>
          <h1 className="font-display mx-auto mt-2 max-w-[640px] text-3xl leading-tight sm:text-4xl">See where your retries multiply, before production does.</h1>
          <p className="mx-auto mt-4 max-w-[620px] leading-relaxed text-muted-foreground">
            Stress your services, make one fail, and count the retries that really happen. Testing runs on your own machine, which keeps your project secure: it is not shared with anyone.
          </p>
          <h2 className="mt-8 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">Install with Homebrew</h2>
          <div className="mx-auto mt-3 max-w-[640px]"><Command text={INSTALL} testId="text-install-command" large /></div>
          <p className="mt-3 text-xs text-muted-foreground">For macOS with Docker Desktop. No account is needed to install.</p>
        </section>

        <section aria-labelledby="home-how">
          <h2 id="home-how" className="font-display text-xl">How it works</h2>
          <ol className="mt-5 grid gap-4">
            <Step number={1} title="Install the tool">
              <p>Copy the Homebrew command above and run it in your terminal.</p>
            </Step>
            <Step number={2} title="Log in from your project folder">
              <p>Replace <span className="num">/checkout/1</span> with a GET path that reaches your other services. The tool asks before it starts anything, then shows a 12-character code.</p>
              <Command text={loginCommand("/checkout/1")} testId="text-login-command" />
            </Step>
            <Step number={3} title="Sign in and enter the code">
              <p>This connects your computer to your account. Then start tests from the browser and read the results there.</p>
              <Button asChild variant="outline" size="sm">
                <Link href="/connect" data-testid="link-home-connect">Enter your code <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
              </Button>
            </Step>
          </ol>
        </section>

        <section aria-labelledby="home-secure" className="rounded-lg border border-primary/40 bg-primary/5 p-6">
          <h2 id="home-secure" className="font-display flex items-center gap-2 text-xl"><ShieldCheck className="h-5 w-5 text-primary" aria-hidden />Your project stays on your machine</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
            {PRIVACY.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </section>

        <section aria-labelledby="home-provides">
          <h2 id="home-provides" className="font-display text-xl">What you get</h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-2">
            {FEATURES.map(([title, body]) => (
              <li key={title} className="rounded-lg border border-card-border bg-card p-5">
                <h3 className="font-medium">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="home-why">
          <h2 id="home-why" className="font-display text-xl">Why it matters</h2>
          <p className="mt-2 max-w-[620px] text-muted-foreground">
            When every layer retries on its own, the attempts multiply, and the extra load lands on a service that is already struggling.
          </p>
          <ol className="mt-5 grid gap-3 sm:grid-cols-4">
            {LAYERS.map(([count, label], index) => (
              <li key={count} className={`rounded-lg border px-4 py-4 ${index === LAYERS.length - 1 ? "border-primary/50 bg-primary/5" : "border-card-border bg-card"}`}>
                <span className="num block text-3xl font-semibold">{count}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{label}</span>
              </li>
            ))}
          </ol>
        </section>

        <div className="grid gap-10 sm:grid-cols-2">
          <section aria-labelledby="home-reads">
            <h2 id="home-reads" className="font-display text-xl">What source analysis reads</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-sm text-muted-foreground">
              {INPUTS.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </section>
          <section aria-labelledby="home-limits">
            <h2 id="home-limits" className="font-display text-xl">Good to know</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-sm text-muted-foreground">
              {LIMITS.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}
