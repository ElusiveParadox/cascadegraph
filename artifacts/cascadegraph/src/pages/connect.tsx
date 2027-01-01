import { useLocation } from "wouter";
import { Command } from "@/components/command";
import { ConnectForm } from "@/components/connect-form";
import { PageHeader, Panel } from "@/components/common";
import { INSTALL, loginCommand } from "@/lib/tool";
import { writeSelection } from "@/lib/workspace";

export default function ConnectPage() {
  const [, navigate] = useLocation();
  const connected = (analysisId: string) => {
    writeSelection({ analysisId, simulationId: undefined });
    navigate(`/measure/${analysisId}`);
  };
  return (
    <>
      <PageHeader kicker="connect" title="Connect your computer">
        Testing runs on your own computer, so your project stays there. Enter the code to start tests from this site and see the results.
      </PageHeader>
      <Panel title="Enter your code">
        <ConnectForm onConnected={connected} />
      </Panel>
      <Panel title="No code yet?">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Install the tool once (macOS with Homebrew and Docker Desktop):</p>
          <Command text={INSTALL} testId="text-install-command" />
          <p className="text-sm text-muted-foreground">
            Then run this in your project folder. Replace <span className="num">/checkout/1</span> with a GET path that reaches your other services.
          </p>
          <Command text={loginCommand("/checkout/1")} testId="text-login-command" />
        </div>
      </Panel>
    </>
  );
}
