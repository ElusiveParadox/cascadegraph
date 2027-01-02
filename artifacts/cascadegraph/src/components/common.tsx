import { type ReactNode, useState } from "react";
import { AlertTriangle, ChevronRight, FileCode2, HelpCircle, RotateCw } from "lucide-react";
import type { Evidence } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/workspace";

export function PageHeader({ kicker, title, children, actions }: { kicker: string; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="rise flex flex-col gap-4 border-b border-border/60 pb-6 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />{kicker}</div>
        <h1 className="font-display mt-2 [overflow-wrap:anywhere] text-[26px] leading-tight md:text-[32px]" data-testid="text-page-title">{title}</h1>
        {children && <div className="mt-2.5 max-w-3xl text-[14.5px] leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, meta, children, className, id }: { title?: ReactNode; meta?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cn("rise min-w-0 max-w-full rounded-lg border border-card-border/70 bg-card shadow-[0_12px_32px_-20px_hsl(250_25%_15%/0.35)]", className)}>
      {title && (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-foreground">{title}</h2>
          {meta && <div className="num text-[11px] text-muted-foreground">{meta}</div>}
        </div>
      )}
      <div className="min-w-0 p-5">{children}</div>
    </section>
  );
}

export function ErrorPanel({ error, onRetry, title = "Request failed" }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div role="alert" data-testid="status-error" className="rise rounded-md border border-destructive/40 bg-destructive/5 p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-destructive">{title}</div>
          <pre className="num mt-1 whitespace-pre-wrap break-words text-xs text-foreground/80">{errorMessage(error)}</pre>
        </div>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry} data-testid="button-retry"><RotateCw className="mr-1.5 h-3.5 w-3.5" />Retry</Button>
        )}
      </div>
    </div>
  );
}

/** Says what is being waited for, above skeletons shaped like what will appear. */
export function Loading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" data-testid="status-loading" className="space-y-3">
      <p className="text-sm text-muted-foreground">{label}</p>
      <div aria-hidden className="space-y-3">{children}</div>
    </div>
  );
}

export function LoadingBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-1/3" />
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid-paper rounded-lg border border-dashed border-input/70 bg-background/60 px-6 py-12 text-center">
      <div className="font-display text-lg">{title}</div>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function Unknown({ children = "unknown" }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-dashed border-chart-3/70 bg-chart-3/10 px-1.5 py-px text-[11px] font-medium tone-warn-text">
      <HelpCircle className="h-3 w-3" />{children}
    </span>
  );
}

export function Value({ v, unit }: { v: number | null | undefined; unit?: string }) {
  if (v === null || v === undefined) return <Unknown />;
  return <span className="num">{v.toLocaleString()}{unit ? <span className="text-muted-foreground"> {unit}</span> : null}</span>;
}

const toneMap: Record<string, string> = {
  ok: "border-chart-2/40 bg-chart-2/10 text-chart-2",
  warn: "border-chart-3/50 bg-chart-3/10 tone-warn-text",
  bad: "border-destructive/40 bg-destructive/10 text-destructive",
  info: "border-border bg-muted text-muted-foreground",
  hot: "border-primary/40 bg-primary/10 text-primary",
};
export function Tag({ tone = "info", children, testId }: { tone?: keyof typeof toneMap; children: ReactNode; testId?: string }) {
  return <span data-testid={testId} className={cn("num inline-flex items-center rounded-sm border px-1.5 py-px text-[10.5px] uppercase tracking-wide", toneMap[tone])}>{children}</span>;
}

export function severityTone(s: string): keyof typeof toneMap {
  const v = s.toLowerCase();
  if (["critical", "high", "error", "failed", "failure"].includes(v)) return "bad";
  if (["medium", "warning", "warn", "partial", "unavailable"].includes(v)) return "warn";
  if (["ok", "passed", "pass", "complete", "completed", "success", "low"].includes(v)) return "ok";
  return "info";
}

export function EvidenceList({ evidence, testPrefix = "evidence" }: { evidence: Evidence[]; testPrefix?: string }) {
  const [open, setOpen] = useState<number | null>(evidence.length ? 0 : null);
  if (!evidence.length) return <div className="text-xs text-muted-foreground"><Unknown>no source evidence</Unknown> This item is not backed by a file excerpt.</div>;
  return (
    <ul className="min-w-0 max-w-full space-y-1.5">
      {evidence.map((ev, i) => (
        <li key={`${ev.path}:${ev.line_start}:${i}`} className="min-w-0 max-w-full overflow-hidden rounded-sm border border-border">
          <button
            type="button"
            onClick={() => setOpen(open === i ? null : i)}
            aria-expanded={open === i}
            data-testid={`button-${testPrefix}-${i}`}
            className="flex w-full items-center gap-2 bg-muted/60 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted"
          >
            <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open === i && "rotate-90")} />
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-chart-2" />
            <span className="num min-w-0 flex-1 truncate">{ev.path}</span>
            <span className="num shrink-0 text-muted-foreground">L{ev.line_start}{ev.line_end !== ev.line_start ? `–${ev.line_end}` : ""}</span>
          </button>
          {open === i && (
            <div className="code-surface">
              {ev.excerpt ? (
                <pre className="num max-w-full overflow-x-auto px-0 py-2 text-[11.5px] leading-5">
                  {ev.excerpt.split("\n").map((line, j) => (
                    <div key={j} className="flex"><span className="w-12 shrink-0 select-none pr-3 text-right code-gutter">{ev.line_start + j}</span><span className="pr-3">{line || " "}</span></div>
                  ))}
                </pre>
              ) : (
                <p className="px-3 py-2 text-[11.5px]" data-testid="text-code-not-sent">The code stays on your computer. Open this file at these lines to see it.</p>
              )}
              <div className="num truncate border-t border-white/10 px-3 py-1 text-[10px] code-gutter" title={ev.sha256}>sha256 {ev.sha256}</div>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-dashed border-border py-1.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  );
}
