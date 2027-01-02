import { useEffect, useState, type ReactNode } from "react";

/** The header stays at the top of the window, and settles into place once the page moves. */
export function HomeHeader({ children }: { children: ReactNode }) {
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    // Two thresholds, so a scroll resting near the top cannot flicker between the states.
    const update = () => setPinned((now) => window.scrollY > (now ? 8 : 32));
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <header className={`cg-hero-header pointer-events-none fixed inset-x-0 top-0 z-40 px-3 pt-3 text-white ${pinned ? "cg-pinned" : ""}`} data-pinned={pinned}>
      <div className="cg-nav pointer-events-auto mx-auto flex w-full max-w-[1100px] items-center justify-between gap-2.5 rounded-full py-2 pl-3 pr-2">
        <span className="flex min-w-0 items-center gap-2.5">
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="cg-logo h-10 w-10 shrink-0" />
          <span className="font-display hidden text-[20px] font-bold min-[420px]:inline">CascadeGraph</span>
        </span>
        {children}
      </div>
    </header>
  );
}
