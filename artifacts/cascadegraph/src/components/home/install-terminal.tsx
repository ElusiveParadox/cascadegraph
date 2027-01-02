import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Check, Copy } from "lucide-react";
import { burst } from "./effects";

/** The install command as a terminal window that celebrates being copied. */
export function InstallTerminal({ text, onCopy }: { text: string; onCopy: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied("yes");
        burst(box.left + box.width / 2, box.top + box.height / 2, 60);
        onCopy();
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(null), 4000);
      },
      () => setCopied("no"),
    );
  };
  const Icon = copied === "yes" ? Check : Copy;

  return (
    <div className={`cg-terminal ${copied === "yes" ? "cg-terminal-done" : ""}`}>
      <div className="cg-terminal-inner">
        <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-2.5" aria-hidden>
          <span className="h-3 w-3 rounded-full bg-[#FF5F57]" />
          <span className="h-3 w-3 rounded-full bg-[#FEBC2E]" />
          <span className="h-3 w-3 rounded-full bg-[#28C840]" />
          <span className="num ml-2 text-[11px] text-white/50">Terminal</span>
        </div>
        <div className="num flex gap-3 px-5 py-4 text-left text-[13px] leading-6 sm:text-[16px]">
          <span className="select-none text-[#FF5A75]" aria-hidden>$</span>
          <pre className="cg-typed min-w-0 whitespace-pre-wrap [font-family:inherit] [overflow-wrap:anywhere]" data-testid="text-install-command">{text}</pre>
          <span className="cg-caret" aria-hidden />
        </div>
        <button type="button" onClick={copy} className="cg-copy" data-testid="text-install-command-copy">
          <Icon className="h-4 w-4" aria-hidden />
          <span aria-live="polite">
            {copied === "yes" ? "Copied! Paste it in your terminal" : copied === "no" ? "Copy failed, select the text" : "Copy command"}
          </span>
        </button>
      </div>
    </div>
  );
}
