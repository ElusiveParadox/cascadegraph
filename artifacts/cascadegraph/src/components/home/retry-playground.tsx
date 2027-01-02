import { useState } from "react";

const MOODS = [
  [1, "Calm. One request, one call."],
  [10, "Warming up."],
  [50, "Ouch. A struggling service feels this."],
  [200, "Retry storm."],
  [Infinity, "Total meltdown."],
] as const;

function Slider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  return (
    <label className="block text-sm font-medium">
      <span className="flex justify-between">{label}<span className="num text-primary">{value}</span></span>
      <input type="range" min={1} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} className="cg-range" />
    </label>
  );
}

/** Drag the sliders and watch one failing request multiply. Arithmetic, not a measurement. */
export function RetryPlayground() {
  const [tries, setTries] = useState(3);
  const [layers, setLayers] = useState(3);
  const calls = tries ** layers;
  const mood = MOODS.find(([limit]) => calls <= limit)![1];
  return (
    <div className="mt-5 grid gap-6 rounded-xl border border-card-border bg-card p-5 sm:grid-cols-[220px_1fr]">
      <div className="space-y-4">
        <h3 className="font-medium">Try it: how bad can it get?</h3>
        <Slider label="Tries per layer" value={tries} max={5} onChange={setTries} />
        <Slider label="Layers that retry" value={layers} max={4} onChange={setLayers} />
        <p aria-live="polite">
          <span key={calls} className="cg-pop num block text-4xl font-semibold text-primary">{calls}</span>
          <span className="block text-sm text-muted-foreground">calls from 1 failing request. {mood}</span>
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap content-start gap-[3px]" aria-hidden>
        {Array.from({ length: calls }, (_, index) => (
          <span key={index} className="cg-dot" style={{ animationDelay: `${Math.min(index * 4, 900)}ms` }} />
        ))}
      </div>
    </div>
  );
}
