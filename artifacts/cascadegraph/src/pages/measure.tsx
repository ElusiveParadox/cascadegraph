import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useParams } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAnalysisQueryKey, useCreateMeasurementCode, useCreateTestRun, useDisconnectAgent, useGetAnalysis,
  type Agent, type Analysis, type MeasuredScenario, type MeasurementCode, type StressRun, type TestRequest, type UserMeasurement,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { WithAnalysis } from "@/components/analysis-loader";
import { EmptyState, ErrorPanel, PageHeader, Panel, Tag } from "@/components/common";
import { fmtDate, fmtNum } from "@/lib/workspace";

const INSTALL = "brew install elusiveparadox/tap/cascadegraph-measure";
// No quotes or shell syntax can pass, so single-quoting the value is enough.
const REQUEST_PATH = /^\/[A-Za-z0-9._~/?=&%-]{0,200}$/;
const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// The tool asks for work every few seconds; the server saves the time at most every 10.
const SILENT_MS = 45_000;

/** The one service that calls others and is never called, if the graph has exactly one. */
function entryService(a: Analysis): string | null {
  const targets = new Set(a.edges.map((e) => e.target));
  const roots = [...new Set(a.edges.map((e) => e.source))].filter((s) => !targets.has(s));
  return roots.length === 1 && SERVICE_NAME.test(roots[0]) ? roots[0] : null;
}

type Link = "none" | "starting" | "ready" | "running" | "silent";

function linkState(agent: Agent | null | undefined, now: number): Link {
  if (!agent || Date.parse(agent.expires_at) <= now) return "none";
  if (agent.job?.status === "running" && now - Date.parse(agent.job.started_at ?? "") < 360_000) return "running";
  if (!agent.last_seen) return "starting";
  return now - Date.parse(agent.last_seen) < SILENT_MS ? "ready" : "silent";
}

function Command({ text, testId }: { text: string; testId: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied("yes"), () => setCopied("no"));
  return (
    <div className="space-y-1.5">
      <pre className="num code-surface whitespace-pre-wrap break-all rounded-sm p-3 text-[12px] leading-5" data-testid={testId}>{text}</pre>
      <Button size="sm" variant="outline" onClick={copy} data-testid={`${testId}-copy`}>
        {copied === "yes" ? "Copied" : copied === "no" ? "Copy failed, select the text" : "Copy"}
      </Button>
    </div>
  );
}

function faultLabel(s: { fault?: string; target?: string | null; delay_ms?: number | null }) {
  if (s.fault === "error") return `${s.target} returns 503`;
  if (s.fault === "delay") return `${s.target} delayed by ${s.delay_ms} ms`;
  return "Everything healthy";
}

function statusSummary(counts: [number, number][]) {
  return counts.map(([status, n]) => `${status === 0 ? "no response" : status} ×${n}`).join(", ");
}

function countStatuses(statuses: number[]): [number, number][] {
  const counts = new Map<number, number>();
  statuses.forEach((s) => counts.set(s, (counts.get(s) ?? 0) + 1));
  return [...counts];
}

function perTarget(calls: { target: string; total: number }[], requests: number) {
  const measured = new Map<string, number>();
  calls.forEach((c) => measured.set(c.target, (measured.get(c.target) ?? 0) + c.total / requests));
  return measured;
}

function CallTable({ measured, predicted, rowId }: { measured: Map<string, number>; predicted?: Record<string, number> | null; rowId: string }) {
  const targets = [...new Set([...measured.keys(), ...Object.keys(predicted ?? {})])].sort();
  const show = (n: number) => fmtNum(n, Number.isInteger(n) ? 0 : 2);
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
          <th className="py-1 pr-2 font-medium">Calls received per request</th>
          <th className="py-1 pr-2 font-medium">Measured</th>
          <th className="py-1 pr-2 font-medium">Predicted</th>
          <th className="py-1 font-medium"><span className="sr-only">Result</span></th>
        </tr>
      </thead>
      <tbody>
        {targets.map((t) => {
          const got = measured.get(t) ?? 0;
          const expected = predicted?.[t];
          return (
            <tr key={t} className="border-t border-dashed border-border" data-testid={`${rowId}-${t}`}>
              <td className="num py-1.5 pr-2 [overflow-wrap:anywhere]">{t}</td>
              <td className="num py-1.5 pr-2">{show(got)}</td>
              <td className="num py-1.5 pr-2">{expected === undefined ? "none" : show(expected)}</td>
              <td className="py-1.5">{expected !== undefined && (Math.abs(got - expected) < 1e-9 ? <Tag tone="ok">match</Tag> : <Tag tone="warn">differs</Tag>)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Scenario({ s, requests }: { s: MeasuredScenario; requests: number }) {
  const measured = perTarget(s.calls.map((c) => ({ target: c.target, total: c.attempts.reduce((x, y) => x + y, 0) })), requests);
  return (
    <Panel title={faultLabel(s)} meta={`${statusSummary(countStatuses(s.statuses))} · slowest ${fmtNum(Math.max(0, ...s.durations_ms))} ms`}>
      <CallTable measured={measured} predicted={s.predicted} rowId={`row-measured-${s.fault}-${s.target ?? "all"}`} />
    </Panel>
  );
}

function Stress({ run }: { run: StressRun }) {
  const figures = [
    ["Requests per second", fmtNum((run.requests * 1000) / Math.max(1, run.elapsed_ms), 1)],
    ["Median", `${fmtNum(run.p50_ms)} ms`],
    ["95th percentile", `${fmtNum(run.p95_ms)} ms`],
    ["99th percentile", `${fmtNum(run.p99_ms)} ms`],
    ["Slowest", `${fmtNum(run.max_ms)} ms`],
  ];
  return (
    <Panel title={faultLabel(run)} meta={`${run.requests} requests, ${run.concurrency} at a time · ${fmtDate(run.received_at)}`}>
      <div data-testid="section-stress-run" className="space-y-3">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {figures.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
              <dd className="num text-lg">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm">Responses: <span className="num">{statusSummary(run.statuses.map((s) => [s.status, s.count]))}</span></p>
        {run.requests < run.planned_requests && (
          <p className="text-xs tone-warn-text">Stopped at the time limit after {run.requests} of {run.planned_requests} requests.</p>
        )}
        <CallTable measured={perTarget(run.calls, run.requests)} predicted={run.predicted} rowId="row-stress" />
        <p className="text-xs text-muted-foreground">The prediction is for one request with no load, so counts can differ under load.</p>
      </div>
    </Panel>
  );
}

function Results({ m, runs }: { m?: UserMeasurement | null; runs: StressRun[] }) {
  if (!m && !runs.length) return <EmptyState title="No results yet">Numbers from tests on your computer appear here.</EmptyState>;
  return (
    <section className="space-y-4" aria-label="Measurement results" data-testid="section-measurement">
      <div className="rounded-md border border-chart-3/60 bg-chart-3/10 px-4 py-3 text-sm">
        <strong>Measured on your machine, not verified by CascadeGraph.</strong>
      </div>
      {runs.map((run) => <Stress key={run.received_at} run={run} />)}
      {m && (
        <>
          <p className="text-sm text-muted-foreground">
            Retry check: {m.requests_per_scenario} request(s) per scenario to <span className="num">{m.entry_service}</span>, received {fmtDate(m.received_at)}.
            {m.prediction_unavailable && <> No prediction to compare with: {m.prediction_unavailable}</>}
          </p>
          {m.scenarios.map((s, i) => <Scenario key={i} s={s} requests={m.requests_per_scenario} />)}
        </>
      )}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 text-sm">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

const inRange = (value: string, max: number) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max;

function TestForm({ agent, busy, pending, onRun }: { agent: Agent; busy: boolean; pending: boolean; onRun: (test: TestRequest) => void }) {
  const [kind, setKind] = useState<TestRequest["kind"]>("stress");
  const [requests, setRequests] = useState("100");
  const [concurrency, setConcurrency] = useState("10");
  const [fault, setFault] = useState("none");
  const [delay, setDelay] = useState("1000");
  const stress = kind === "stress";
  const [faultKind, target] = fault.split(":") as [NonNullable<TestRequest["fault"]>, string | undefined];
  const max = stress ? 1000 : 20;
  const valid = inRange(requests, max) && (!stress || inRange(concurrency, 50)) && (faultKind !== "delay" || inRange(delay, 10000));
  const choose = (next: TestRequest["kind"]) => {
    setKind(next);
    setRequests(next === "stress" ? "100" : "5");
    setFault("none");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    onRun({
      kind, requests: Number(requests), concurrency: stress ? Number(concurrency) : 1, fault: faultKind,
      target: target ?? null, delay_ms: faultKind === "delay" ? Number(delay) : null,
    });
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 text-sm">
          <span className="mb-1 block text-muted-foreground">Test</span>
          <Select value={kind} onValueChange={(v) => choose(v as TestRequest["kind"])}>
            <SelectTrigger data-testid="select-test-kind" aria-label="Test"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="stress">Stress test</SelectItem>
              <SelectItem value="retries">Retry check</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Field label={stress ? "Requests (1–1000)" : "Requests per scenario (1–20)"}>
          <Input type="number" min={1} max={max} value={requests} onChange={(e) => setRequests(e.target.value)} aria-invalid={!inRange(requests, max)} className="num" data-testid="input-test-requests" />
        </Field>
        {stress && (
          <Field label="At the same time (1–50)">
            <Input type="number" min={1} max={50} value={concurrency} onChange={(e) => setConcurrency(e.target.value)} aria-invalid={!inRange(concurrency, 50)} className="num" data-testid="input-test-concurrency" />
          </Field>
        )}
        <div className="min-w-0 text-sm">
          <span className="mb-1 block text-muted-foreground">{stress ? "Fault" : "Extra scenario"}</span>
          <Select value={fault} onValueChange={setFault}>
            <SelectTrigger data-testid="select-test-fault" aria-label="Fault"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              {stress && agent.targets.map((t) => <SelectItem key={`e${t}`} value={`error:${t}`}>{t} returns 503</SelectItem>)}
              {agent.targets.map((t) => <SelectItem key={`d${t}`} value={`delay:${t}`}>{t} is slow</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {faultKind === "delay" && (
          <Field label="Delay in ms (1–10000)">
            <Input type="number" min={1} max={10000} value={delay} onChange={(e) => setDelay(e.target.value)} aria-invalid={!inRange(delay, 10000)} className="num" data-testid="input-test-delay" />
          </Field>
        )}
      </div>
      {!stress && <p className="text-xs text-muted-foreground">Sends requests with every service healthy, then with each called service failing in turn.</p>}
      <Button type="submit" disabled={!valid || busy || pending} data-testid="button-run-test">
        {busy ? (agent.job?.status === "running" ? "Running on your computer…" : "Waiting for your computer…") : "Run test"}
      </Button>
    </form>
  );
}

const STATUS: Record<Exclude<Link, "none">, string> = {
  starting: "Connected. Your computer is building and starting the services.",
  ready: "Connected and ready for tests.",
  running: "Running a test.",
  silent: "Your computer stopped responding. Check the terminal, or disconnect and create a new command.",
};

function MeasureView({ analysis }: { analysis: Analysis }) {
  const [path, setPath] = useState("");
  const [issued, setIssued] = useState<MeasurementCode | null>(null);
  const [now, setNow] = useState(Date.now);
  const cache = useQueryClient();
  const refresh = () => cache.invalidateQueries({ queryKey: getGetAnalysisQueryKey(analysis.id) });
  const create = useCreateMeasurementCode({ mutation: { onSuccess: setIssued } });
  const run = useCreateTestRun({ mutation: { onSuccess: refresh } });
  const disconnect = useDisconnectAgent({ mutation: { onSuccess: () => { setIssued(null); return refresh(); } } });

  const agent = analysis.agent;
  const link = linkState(agent, now);
  const busy = link === "running" || (!!agent?.job && now - Date.parse(agent.job.created_at) < SILENT_MS);
  // Shares the loader's cache entry, so the page follows the connected computer.
  const interval = issued || busy || link === "starting" ? 3000 : link === "none" ? false : 10_000;
  useGetAnalysis(analysis.id, { query: { queryKey: getGetAnalysisQueryKey(analysis.id), refetchInterval: interval } });
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  // A connection uses the code up; an unused one expires.
  useEffect(() => {
    if (issued && (agent || Date.parse(issued.expires_at) <= now)) setIssued(null);
  }, [agent, issued, now]);

  const valid = REQUEST_PATH.test(path);
  const entry = entryService(analysis);
  const command = issued && valid
    ? `cascadegraph-measure connect --path '${path}'${entry ? ` --entry ${entry}` : ""} --server ${window.location.origin} --code ${issued.code}`
    : null;
  return (
    <>
      <PageHeader kicker="measure" title="Test your running services">
        Connect your project, then start stress tests and retry checks from this page. Your services run in Docker on your own computer, and only numbers come back.
      </PageHeader>
      <Panel title="1. Install once">
        <p className="mb-3 text-sm text-muted-foreground">Needs macOS, Homebrew and Docker Desktop. Nothing is added to your project folder.</p>
        <Command text={INSTALL} testId="text-install-command" />
      </Panel>
      <Panel title="2. Connect your project">
        {link !== "none" && agent ? (
          <div className="space-y-3" data-testid="section-connection">
            <p className={link === "silent" ? "text-sm tone-warn-text" : "text-sm"} role="status">{STATUS[link]}</p>
            <p className="text-xs text-muted-foreground">
              Requests go to <span className="num">{agent.entry_service}</span> · tool {agent.tool_version} · connection ends {fmtDate(agent.expires_at)}
            </p>
            <Button size="sm" variant="outline" onClick={() => disconnect.mutate({ analysisId: analysis.id })} disabled={disconnect.isPending} data-testid="button-disconnect">Disconnect</Button>
          </div>
        ) : (
          <>
            <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate({ analysisId: analysis.id }); }}>
              <div className="min-w-0 flex-1">
                <Field label="Request path to test (a GET that reaches your other services)">
                  <Input value={path} onChange={(e) => setPath(e.target.value.trim())} placeholder="/checkout/1" aria-invalid={path !== "" && !valid} data-testid="input-measure-path" />
                </Field>
              </div>
              <Button type="submit" disabled={!valid || create.isPending} data-testid="button-create-code">
                {create.isPending ? "Creating" : issued ? "New code" : "Create command"}
              </Button>
            </form>
            {path !== "" && !valid && <p className="mt-2 text-xs tone-warn-text" role="alert">Start with / and use only letters, digits and . _ ~ / ? = &amp; % -</p>}
            {command && (
              <div className="mt-4 space-y-2">
                <p className="text-sm">Run this in your project folder, with Docker Desktop running:</p>
                <Command text={command} testId="text-measure-command" />
                <p className="text-xs text-muted-foreground">The code works once and expires {fmtDate(issued!.expires_at)}. This page updates when your computer connects.</p>
              </div>
            )}
          </>
        )}
        {create.isError && <div className="mt-3"><ErrorPanel error={create.error} title="Could not create a code" /></div>}
        {disconnect.isError && <div className="mt-3"><ErrorPanel error={disconnect.error} title="Could not disconnect" /></div>}
        <p className="mt-4 text-xs text-muted-foreground">
          The tool builds and runs your project's code on your computer, so use it only on code you trust. CascadeGraph's server does not run it. This page chooses only how much load to send and which service fails. Source code, the request path, headers, bodies and environment values are not sent.
        </p>
      </Panel>
      {agent && (link === "ready" || link === "running") && (
        <Panel title="3. Run a test">
          <TestForm agent={agent} busy={busy} pending={run.isPending} onRun={(data) => run.mutate({ analysisId: analysis.id, data })} />
          {run.isError && <div className="mt-3"><ErrorPanel error={run.error} title="Could not start the test" /></div>}
          {agent.last_error && <p className="mt-3 text-sm tone-warn-text" role="alert">The last test did not finish: {agent.last_error}</p>}
        </Panel>
      )}
      <Results m={analysis.user_measurement} runs={analysis.stress_runs ?? []} />
    </>
  );
}

export default function MeasurePage() {
  const { id } = useParams<{ id: string }>();
  return <WithAnalysis id={id}>{(a) => <MeasureView key={a.id} analysis={a} />}</WithAnalysis>;
}
