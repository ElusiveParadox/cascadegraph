import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A terminal command with a copy button. */
export function Command({ text, testId, onCopy }: { text: string; testId: string; onCopy?: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = () => navigator.clipboard.writeText(text).then(() => { setCopied("yes"); onCopy?.(); }, () => setCopied("no"));
  const Icon = copied === "yes" ? Check : Copy;
  return (
    <div className="space-y-1.5">
      <pre className="num code-surface min-w-0 max-w-full whitespace-pre-wrap rounded-sm p-3 text-[12px] leading-5 [overflow-wrap:anywhere]" data-testid={testId}>{text}</pre>
      <Button size="sm" variant="outline" onClick={copy} data-testid={`${testId}-copy`}>
        <Icon className="mr-1.5 h-3.5 w-3.5" aria-hidden />
        {copied === "yes" ? "Copied" : copied === "no" ? "Copy failed, select the text" : "Copy"}
      </Button>
    </div>
  );
}
