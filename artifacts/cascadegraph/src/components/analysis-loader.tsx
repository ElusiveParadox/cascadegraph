import { type ReactNode, useEffect } from "react";
import { Link } from "wouter";
import { getGetAnalysisQueryKey, useGetAnalysis, type Analysis } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorPanel, LoadingBlock } from "@/components/common";
import { writeSelection } from "@/lib/workspace";

/** A connected computer's record before that computer has read the project. */
export function awaitingAnalysis(a: Analysis | undefined): boolean {
  return a?.source_type === "computer" && !a.local_fingerprint;
}

export function AwaitingAnalysis({ id }: { id: string }) {
  return (
    <EmptyState title="Waiting for your computer" action={<Button asChild variant="outline"><Link href={`/measure/${id}`} data-testid="link-open-measure">Open Measure</Link></Button>}>
      Your computer reads the project and sends what it finds while <span className="num">cg login</span> is running. It appears here by itself. If the terminal says no analysis was sent, it gives the reason there.
    </EmptyState>
  );
}

export function WithAnalysis({ id, children, needsSource = true, loading = <LoadingBlock rows={5} /> }: { id: string; children: (a: Analysis) => ReactNode; needsSource?: boolean; loading?: ReactNode }) {
  const q = useGetAnalysis(id, { query: { enabled: !!id, queryKey: getGetAnalysisQueryKey(id), refetchInterval: (query) => (needsSource && awaitingAnalysis(query.state.data) ? 3000 : false) } });
  useEffect(() => { if (q.data) writeSelection({ analysisId: q.data.id }); }, [q.data]);
  if (q.isLoading) return <>{loading}</>;
  if (q.isError) {
    const status = (q.error as { status?: number } | null)?.status;
    if (status === 404) {
      return <EmptyState title="Analysis not found" action={<Button asChild variant="outline"><Link href="/" data-testid="link-back-overview">Back to overview</Link></Button>}>
        It may have expired, been deleted, or belong to a different browser session.
      </EmptyState>;
    }
    return <ErrorPanel error={q.error} onRetry={() => q.refetch()} title="Could not load analysis" />;
  }
  if (!q.data) return null;
  if (needsSource && awaitingAnalysis(q.data)) return <AwaitingAnalysis id={q.data.id} />;
  return <>{children(q.data)}</>;
}
