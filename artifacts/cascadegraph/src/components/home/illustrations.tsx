import { FileCode2, FolderOpen, Laptop, Terminal, UserRound } from "lucide-react";

const RED = "hsl(var(--primary))";
const SOFT = "hsl(var(--primary) / .18)";

const ART = {
  "Stress test": (
    <>
      {[12, 22, 16, 30, 24, 40, 34].map((height, index) => (
        <rect key={index} x={8 + index * 16} y={48 - height} width="9" height={height} rx="4" fill={index > 4 ? RED : SOFT} />
      ))}
    </>
  ),
  "Retry check": (
    <>
      <path className="cg-flow" d="M16 28 L49 13 M16 28 L49 28 M16 28 L49 43 M59 12 L98 8 M59 28 L98 28 M59 44 L98 48" stroke={RED} strokeWidth="1.5" fill="none" />
      <circle cx="16" cy="28" r="7" fill={RED} />
      {[12, 28, 44].map((y) => <circle key={y} cx="54" cy={y} r="5" fill={SOFT} stroke={RED} />)}
      {[8, 28, 48].map((y) => <circle key={y} cx="102" cy={y} r="4" fill="none" stroke="currentColor" />)}
    </>
  ),
  "Fault injection": (
    <>
      <path d="M24 28 H44 M76 28 H96" stroke="currentColor" strokeWidth="1.5" className="cg-flow" />
      <circle cx="16" cy="28" r="8" fill={SOFT} stroke={RED} />
      <circle cx="104" cy="28" r="8" fill="none" stroke="currentColor" />
      <rect x="44" y="16" width="32" height="24" rx="10" fill={RED} />
      <text x="60" y="32" textAnchor="middle" fontSize="11" fontWeight="700" fill="#fff">503</text>
    </>
  ),
  "Service graph": (
    <>
      <path d="M26 28 L54 12 M26 28 L54 44 M72 12 L92 28 M72 44 L92 28" stroke="currentColor" strokeWidth="1.2" fill="none" />
      {[[8, 20], [54, 4], [54, 36], [92, 20]].map(([x, y], index) => (
        <rect key={index} x={x} y={y} width="18" height="16" rx="6" fill={index === 2 ? RED : SOFT} stroke={RED} />
      ))}
    </>
  ),
  Simulation: (
    <>
      <path d="M8 46 C40 44 66 34 112 6" stroke={RED} strokeWidth="2.5" fill="none" strokeLinecap="round" />
      <path d="M8 46 C44 42 72 40 112 36" stroke="currentColor" strokeWidth="2" strokeDasharray="5 5" fill="none" strokeLinecap="round" />
      <circle cx="112" cy="6" r="4" fill={RED} />
      <circle cx="112" cy="36" r="4" fill="currentColor" />
    </>
  ),
  "Security and reports": (
    <>
      <path d="M30 6 L50 13 V28 C50 40 41 47 30 51 C19 47 10 40 10 28 V13 Z" fill={SOFT} stroke={RED} strokeWidth="1.5" />
      <path d="M21 28 L28 35 L40 21" stroke={RED} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="66" y="6" width="42" height="45" rx="8" fill="none" stroke="currentColor" />
      <path d="M74 18 H100 M74 27 H100 M74 36 H90" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
} as const;

export type Feature = keyof typeof ART;

/** A small drawing for one feature card. Decoration: the card's text says it all. */
export function FeatureArt({ feature }: { feature: Feature }) {
  return <svg viewBox="0 0 120 56" className="h-14 w-[120px] text-muted-foreground" aria-hidden>{ART[feature]}</svg>;
}

function Tile({ icon: Icon, label }: { icon: typeof Terminal; label: string }) {
  return (
    <span className="flex flex-col items-center gap-1.5">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
    </span>
  );
}

function Trail() {
  return <span className="cg-trail mb-5 w-10 shrink-0" />;
}

/** The drawing beside each setup step. */
export function StepArt({ step }: { step: 1 | 2 | 3 }) {
  return (
    <div className="hidden w-[190px] shrink-0 flex-col items-center justify-center gap-3 md:flex" aria-hidden>
      {step === 1 && (
        <div className="flex items-center gap-2"><Tile icon={Terminal} label="Terminal" /><Trail /><Tile icon={Laptop} label="Installed" /></div>
      )}
      {step === 2 && (
        <div className="flex items-center gap-2"><Tile icon={FolderOpen} label="Your project" /><Trail /><Tile icon={Terminal} label="cg login" /></div>
      )}
      {step === 3 && (
        <>
          <div className="flex items-center gap-2"><Tile icon={Terminal} label="Code" /><Trail /><Tile icon={UserRound} label="Your account" /></div>
          <div className="grid grid-cols-6 gap-1">
            {Array.from({ length: 12 }, (_, index) => (
              <span key={index} className="cg-slot" style={{ animationDelay: `${index * 0.18}s` }} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const STAYS = ["Source code", "Request paths", "Headers and bodies", "Environment values"];
const SENT = ["Service names and calls", "Retry settings", "Security findings", "Call counts and timings"];

/** What the tool keeps on the computer and what it sends to the account. */
export function DataFlow() {
  const side = (icon: typeof Terminal, title: string, items: string[], sent: boolean) => {
    const Icon = icon;
    return (
      <div className={`rounded-2xl border bg-card p-4 ${sent ? "border-card-border" : "border-primary/40"}`}>
        <p className="flex items-center gap-2 text-sm font-semibold"><Icon className="h-4 w-4 text-primary" aria-hidden />{title}</p>
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {items.map((item) => (
            <li key={item} className={`rounded-full px-2.5 py-1 text-xs ${sent ? "bg-muted text-muted-foreground" : "bg-primary/10 font-medium text-primary"}`}>{item}</li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <div className="mt-5 grid items-center gap-3 sm:grid-cols-[1fr_96px_1fr]">
      {side(FileCode2, "Stays on your computer", STAYS, false)}
      <div className="hidden flex-col items-center gap-1 sm:flex" aria-hidden>
        <span className="text-[11px] text-muted-foreground">results only</span>
        <span className="cg-trail w-full" />
      </div>
      {side(UserRound, "Sent to your account", SENT, true)}
    </div>
  );
}
