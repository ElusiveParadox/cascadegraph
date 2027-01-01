import { Link, useParams } from "wouter";
import type { Analysis } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { WithAnalysis } from "@/components/analysis-loader";
import { EmptyState, PageHeader, Panel } from "@/components/common";
import { SecurityList, securityChecked, securityProblems } from "@/components/security-problems";

function SecurityView({ analysis }: { analysis: Analysis }) {
  const problems = securityProblems(analysis);
  return (
    <>
      <PageHeader kicker="security" title="Security issues">
        <Button asChild variant="outline"><Link href={`/analyses/${analysis.id}`} data-testid="link-to-analysis">Service graph</Link></Button>
      </PageHeader>
      {problems.length ? (
        <Panel title="Security problems" meta={problems.length} className="border-destructive"><SecurityList problems={problems} /></Panel>
      ) : securityChecked(analysis) ? (
        <EmptyState title="None found">The Compose security checks found no issues in this analysis.</EmptyState>
      ) : (
        <EmptyState title="Not checked">This analysis has no security check results. Add a Compose file and analyze the source again.</EmptyState>
      )}
      <p className="text-xs text-muted-foreground">These checks read a few Compose settings. They are not a full security audit.</p>
    </>
  );
}

export default function SecurityPage() {
  const { id } = useParams<{ id: string }>();
  return <WithAnalysis id={id}>{(a) => <SecurityView analysis={a} />}</WithAnalysis>;
}
