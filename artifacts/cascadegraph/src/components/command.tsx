import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A terminal command with a copy button. `large` centres it as a page's main action. */
export function Command({ text, testId, large = false }: { text: string; testId: string; large?: boolean }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied("yes"), () => setCopied("no"));
  const Icon = copied === "yes" ? Check : Copy;
  return (
    <div className={large ? "flex min-w-0 flex-col items-center gap-3" : "space-y-1.5"}>
      <pre className={cn(
        "num code-surface min-w-0 max-w-full whitespace-pre-wrap rounded-sm p-3 text-[12px] leading-5 [overflow-wrap:anywhere]",
        large && "rounded-lg px-5 py-4 text-left text-[13px] leading-6 sm:text-[16px]",
      )} data-testid={testId}>{text}</pre>
      <Button size={large ? "default" : "sm"} variant={large ? "default" : "outline"} onClick={copy} data-testid={`${testId}-copy`}>
        <Icon className="mr-1.5 h-3.5 w-3.5" aria-hidden />
        {copied === "yes" ? "Copied" : copied === "no" ? "Copy failed, select the text" : large ? "Copy command" : "Copy"}
      </Button>
    </div>
  );
}
