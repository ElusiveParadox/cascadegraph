import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConnectComputer } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { CodeBoxes } from "@/components/code-boxes";
import { ErrorPanel, Loading } from "@/components/common";
import { Skeleton } from "@/components/ui/skeleton";
import { refreshAnalysis } from "@/lib/invalidate";
import { createSecretCode } from "@/lib/secret-code";

/** Where the code shown by `cg login` is entered. */
export function ConnectForm({ analysisId, onConnected }: { analysisId?: string; onConnected?: (analysisId: string) => void }) {
  const [code] = useState(createSecretCode);
  const [filled, setFilled] = useState(code.filled);
  // Hashing needs HTTPS or localhost.
  const [insecure, setInsecure] = useState(false);
  const clear = () => {
    code.clear();
    setFilled(code.filled());
  };
  const cache = useQueryClient();
  const connect = useConnectComputer({
    mutation: {
      onSuccess: ({ analysis_id }) => {
        clear();
        refreshAnalysis(cache, analysis_id);
        onConnected?.(analysis_id);
      },
    },
  });
  const complete = filled.every(Boolean);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!complete || connect.isPending) return;
    try {
      connect.mutate({ data: { code_sha256: await code.sha256(), analysis_id: analysisId ?? null } });
    } catch {
      setInsecure(true);
    }
  };
  return (
    <div className="space-y-3">
      <form onSubmit={submit} className="space-y-3" data-testid="input-login-code">
        <p className="text-sm text-muted-foreground">12-character code from your terminal</p>
        <CodeBoxes code={code} filled={filled} onChange={setFilled} />
        <div className="flex gap-2">
          <Button type="submit" disabled={!complete || connect.isPending} data-testid="button-connect">
            {connect.isPending ? "Connecting" : "Connect"}
          </Button>
          <Button type="button" variant="outline" onClick={() => { clear(); connect.reset(); }} disabled={!filled.some(Boolean)} data-testid="button-clear-code">
            Clear
          </Button>
        </div>
      </form>
      {/* Stays after success until the page shows the connected computer. */}
      {(connect.isPending || connect.isSuccess) && (
        <Loading label={connect.isPending ? "Checking your code…" : "Code accepted. Loading your computer…"}>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-8 w-40" />
        </Loading>
      )}
      <p className="text-xs text-muted-foreground">
        Only enter a code that your own terminal is showing. Each character shows as * and cannot be shown again; codes never use 0, O, 1 or I. A code works once and expires after 10 minutes. The connection then lasts up to 6 hours, and you can disconnect it sooner on the Measure tab.
      </p>
      {insecure && <ErrorPanel error={new Error("Open this site over HTTPS to enter a code.")} title="Could not connect" />}
      {connect.isError && <ErrorPanel error={connect.error} title="Could not connect" />}
    </div>
  );
}
