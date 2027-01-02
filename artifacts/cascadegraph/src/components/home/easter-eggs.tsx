import { useCallback, useEffect, useRef, useState } from "react";
import { burst, reducedMotion } from "./effects";

const SECRETS = {
  konami: { hint: "An old cheat code: arrows, then two letters.", message: "Retry storm unleashed. Everybody retries!" },
  logo: { hint: "The big name likes attention.", message: "1 → 3 → 9 → 27. You made it cascade." },
  cg: { hint: "Type the tool's two-letter name.", message: "cg: command found. You speak terminal." },
  breaker: { hint: "Something at the bottom should not be pressed.", message: "Circuit breaker open. Nicely done." },
} as const;

export type Secret = keyof typeof SECRETS;
const KEY = "cg-secrets";
const KONAMI = "arrowup,arrowup,arrowdown,arrowdown,arrowleft,arrowright,arrowleft,arrowright,b,a";

function stored(): Secret[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? (Object.keys(SECRETS) as Secret[]).filter((key) => saved.includes(key)) : [];
  } catch {
    return []; // storage blocked or edited: start the hunt again
  }
}

function storm() {
  for (let i = 0; i < 6; i++) {
    window.setTimeout(() => burst(Math.random() * window.innerWidth, Math.random() * window.innerHeight * 0.6, 14, ["retry", "503", "retry", "timeout"]), i * 220);
  }
  if (!reducedMotion()) {
    document.body.animate(
      [0, -7, 6, -5, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: 500, iterations: 2 },
    );
  }
}

/** The list of secrets found on this page, and the keyboard ones. */
export function useSecrets() {
  const [found, setFound] = useState<Secret[]>(stored);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number>(undefined);

  const unlock = useCallback((secret: Secret) => {
    setFound((current) => (current.includes(secret) ? current : [...current, secret]));
    setMessage(SECRETS[secret].message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(null), 4000);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(found));
    } catch {
      // Storage blocked: the count just lasts for this visit.
    }
  }, [found]);

  useEffect(() => {
    let keys: string[] = [];
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      keys = [...keys, event.key.toLowerCase()].slice(-10);
      if (keys.join() === KONAMI) {
        storm();
        unlock("konami");
      } else if (keys.slice(-2).join("") === "cg") {
        burst(window.innerWidth / 2, window.innerHeight / 2, 24, ["cg", "$", "enter"]);
        unlock("cg");
      }
    };
    window.addEventListener("keydown", press);
    console.info("%cPsst. There are 4 secrets on this page. Try typing the tool's name.", "color:#E6002B;font-weight:700");
    return () => {
      window.removeEventListener("keydown", press);
      window.clearTimeout(timer.current);
    };
  }, [unlock]);

  return { found, message, unlock };
}

export function SecretTracker({ found, message }: { found: Secret[]; message: string | null }) {
  const [open, setOpen] = useState(false);
  const all = Object.keys(SECRETS) as Secret[];
  return (
    <div className="fixed bottom-4 right-4 z-40 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2">
      <div role="status">
        {message && <p className="cg-pop rounded-lg bg-[#131215] px-4 py-3 text-sm font-medium text-white shadow-lg">{message}</p>}
      </div>
      {open && (
        <ul id="cg-secret-list" className="cg-pop w-64 space-y-2 rounded-lg border border-card-border bg-card p-4 text-xs shadow-lg">
          {all.map((key) => (
            <li key={key} className={found.includes(key) ? "font-semibold text-primary" : "text-muted-foreground"}>
              <span className={`cg-pip mr-2 ${found.includes(key) ? "cg-pip-on" : ""}`} aria-hidden />
              {SECRETS[key].hint}
              {found.includes(key) && <span className="sr-only"> (found)</span>}
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="cg-secret-list"
        className="num rounded-full border border-card-border bg-card px-3 py-1.5 text-xs font-semibold shadow-md transition-transform hover:scale-105">
        {all.map((key, index) => <span key={key} className={`cg-pip mr-1 ${index < found.length ? "cg-pip-on" : ""}`} aria-hidden />)}
        <span className="ml-1">{found.length}/{all.length}</span><span className="sr-only sm:not-sr-only"> secrets</span>
      </button>
    </div>
  );
}

/** Every press triples the retries until the breaker opens. */
export function DoNotRetry({ onTrip }: { onTrip: () => void }) {
  const [presses, setPresses] = useState(0);
  const tripped = presses >= 4;
  return (
    <div className="text-center">
      <button type="button" className={`cg-danger ${tripped ? "cg-danger-open" : ""}`}
        onClick={(event) => {
          if (tripped) return setPresses(0);
          const box = event.currentTarget.getBoundingClientRect();
          burst(box.left + box.width / 2, box.top, 3 ** presses, ["retry"]);
          setPresses(presses + 1);
          if (presses === 3) onTrip();
        }}>
        {tripped ? "Breaker open. Reset?" : presses ? `Retry again? (${3 ** presses} calls)` : "Do not retry"}
      </button>
    </div>
  );
}
