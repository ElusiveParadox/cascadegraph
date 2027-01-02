import { Command } from "@/components/command";
import { LOGIN } from "@/lib/tool";

/** The one command that connects a computer, and what it asks the first time. */
export function LoginCommand({ testId, onCopy }: { testId: string; onCopy?: () => void }) {
  return (
    <div className="space-y-2">
      <Command text={LOGIN} testId={testId} onCopy={onCopy} />
      <p className="text-sm text-muted-foreground">
        The first time, it asks for a GET path that reaches your other services, such as <span className="num">/checkout/1</span>. If it also asks for a site address, use this one:
      </p>
      <Command text={window.location.origin} testId="text-site-address" />
      <p className="text-sm text-muted-foreground">
        Run <span className="num">cg help</span> to see every command. Disconnect on this website, or remove the tool with <span className="num">cg uninstall</span>.
      </p>
    </div>
  );
}
