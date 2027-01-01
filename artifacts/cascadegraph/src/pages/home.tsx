import { Link } from "wouter";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthState } from "@/lib/auth-context";

const STEPS = [
  ["Add your source", "A public GitHub URL, individual files, a ZIP of up to 50 MiB, or the bundled sample if you only want to look around."],
  ["Check the evidence", "Retry policies and call edges point to a file and line. Correct anything that is wrong before you simulate."],
  ["Simulate failures", "Retries, backoff, jitter, timeouts, deadlines, worker limits and queues, with a fixed seed so runs repeat."],
  ["Compare and export", "Put a candidate policy beside your current one and download the result as a JSON report."],
] as const;

const INPUTS = [
  "Python retries written with Tenacity or urllib3 / requests",
  "Istio VirtualService retry and timeout settings",
  "Docker Compose services, plus a cascadegraph.yaml file that says who calls whom",
  "A few serious Compose security settings",
] as const;

const LIMITS = [
  "Your code is read, never run.",
  "Results are predictions under stated assumptions, not a production safety guarantee.",
  "Analyses are removed after 24 hours, so export the reports you want to keep.",
  "AI-assisted extraction is optional and off by default. It sends source excerpts to a model provider only when you turn it on.",
] as const;

/** One failing request as it travels through three layers of callers. */
const LAYERS = [
  ["1", "user request"],
  ["3", "first layer tries 3 times"],
  ["9", "second layer tries each 3 times"],
  ["27", "calls hit the failing service"],
] as const;

function Actions() {
  const { available, signedIn } = useAuthState();
  if (!available || signedIn) {
    return (
      <Button asChild>
        <Link href={available ? "/workspace" : "/"} data-testid="link-home-open">Open the workbench <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button asChild>
        <Link href="/sign-up" data-testid="link-home-sign-up">Create a free account <ArrowRight className="ml-1.5 h-4 w-4" /></Link>
      </Button>
      <Button asChild variant="outline">
        <Link href="/sign-in" data-testid="link-home-sign-in">Sign in</Link>
      </Button>
    </div>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-[100dvh] bg-background" data-testid="page-home">
      <header className="mx-auto flex w-full max-w-[1000px] items-center gap-2.5 px-5 py-5">
        <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="h-7 w-7" />
        <span className="font-display text-[16px]">CascadeGraph</span>
      </header>
      <main className="mx-auto w-full max-w-[1000px] space-y-14 px-5 pb-16">
        <section className="grid-paper rise rounded-xl border border-card-border px-6 py-12 sm:px-10">
          <p className="font-editorial text-muted-foreground">Retry-policy analysis for backend and platform engineers</p>
          <h1 className="font-display mt-2 max-w-[640px] text-3xl leading-tight sm:text-4xl">See where your retries multiply, before production does.</h1>
          <p className="mt-4 max-w-[620px] leading-relaxed text-muted-foreground">
            CascadeGraph reads your service code, finds each retry policy with the file and line that prove it, draws who calls whom, and replays failure scenarios so you can compare your current settings with safer ones.
          </p>
          <div className="mt-7"><Actions /></div>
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

        <section aria-labelledby="home-how">
          <h2 id="home-how" className="font-display text-xl">How it works</h2>
          <ol className="mt-5 grid gap-4 sm:grid-cols-2">
            {STEPS.map(([title, body], index) => (
              <li key={title} className="rounded-lg border border-card-border bg-card p-5">
                <h3 className="font-medium"><span className="num mr-2 text-primary">{index + 1}</span>{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <div className="grid gap-10 sm:grid-cols-2">
          <section aria-labelledby="home-reads">
            <h2 id="home-reads" className="font-display text-xl">What it can read</h2>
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

        <section aria-labelledby="home-measure" className="rounded-lg border border-card-border bg-card p-6">
          <h2 id="home-measure" className="font-display text-xl">Want measured numbers?</h2>
          <p className="mt-2 max-w-[640px] text-sm leading-relaxed text-muted-foreground">
            An optional command-line tool for macOS with Docker counts the real calls between your running services while one of them fails. It runs on your computer; the CascadeGraph server never runs your code.
          </p>
          <div className="mt-5"><Actions /></div>
        </section>
      </main>
    </div>
  );
}
