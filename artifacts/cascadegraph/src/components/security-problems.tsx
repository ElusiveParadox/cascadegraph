import type { Analysis, Finding } from "@workspace/api-client-react";
import { EvidenceList, Tag, severityTone } from "@/components/common";

export function securityProblems(analysis: Analysis): Finding[] {
  return analysis.findings.filter((f) => f.category === "security");
}

/** False for analyses without a Compose file or saved before the checks existed. */
export function securityChecked(analysis: Analysis): boolean {
  return securityProblems(analysis).length > 0 || analysis.stages.includes("Compose security checks completed");
}

export function SecurityList({ problems }: { problems: Finding[] }) {
  return (
    <ul className="space-y-2">{problems.map((f, i) => (
      <li key={i} className="flex gap-3 rounded-sm border border-border p-3" data-testid={`card-security-${i}`}>
        <div className="pt-0.5"><Tag tone={severityTone(f.severity)}>{f.severity}</Tag></div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{f.title}</div>
          <div className="mt-0.5 break-words text-sm text-muted-foreground">{f.detail}</div>
          {!!f.evidence?.length && <div className="mt-2"><EvidenceList evidence={f.evidence} testPrefix={`security-${i}-evidence`} /></div>}
        </div>
      </li>))}</ul>
  );
}
