import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConnectComputer } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorPanel } from "@/components/common";
import { refreshAnalysis } from "@/lib/invalidate";

const CODE_LENGTH = 12;

/** Where the code shown by `cascadegraph-measure login` is entered. */
export function ConnectForm({ analysisId, onConnected }: { analysisId?: string; onConnected?: (analysisId: string) => void }) {
  const [code, setCode] = useState("");
  const cache = useQueryClient();
  const connect = useConnectComputer({
    mutation: {
      onSuccess: ({ analysis_id }) => {
        setCode("");
        refreshAnalysis(cache, analysis_id);
        onConnected?.(analysis_id);
      },
    },
  });
  // The server ignores case, spaces and dashes, so a retyped code still works.
  const complete = code.replace(/[\s-]/g, "").length === CODE_LENGTH;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (complete) connect.mutate({ data: { code, analysis_id: analysisId ?? null } });
  };
  return (
    <div className="space-y-3">
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="block min-w-0 flex-1 text-sm">
          <span className="mb-1 block text-muted-foreground">12-character code from your terminal</span>
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={40}
            autoComplete="off" autoCapitalize="characters" spellCheck={false}
            className="num tracking-[0.2em]" data-testid="input-login-code" />
        </label>
        <Button type="submit" disabled={!complete || connect.isPending} data-testid="button-connect">
          {connect.isPending ? "Connecting" : "Connect"}
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">Only enter a code that your own terminal is showing. It works once and expires after 10 minutes.</p>
      {connect.isError && <ErrorPanel error={connect.error} title="Could not connect" />}
    </div>
  );
}
