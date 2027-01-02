import { useEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from "react";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Throws confetti from a point of the window. */
export function burst(x: number, y: number, count = 36, words: readonly string[] = []) {
  if (reducedMotion()) return;
  const colors = ["#E6002B", "#FF5A75", "#131215", "#FFB800", "#F5F5F2"];
  for (let i = 0; i < count; i++) {
    const piece = document.createElement("span");
    piece.className = words.length ? "cg-spark cg-spark-word" : "cg-spark";
    piece.setAttribute("aria-hidden", "true");
    if (words.length) piece.textContent = words[i % words.length]!;
    else piece.style.background = colors[i % colors.length]!;
    piece.style.left = `${x}px`;
    piece.style.top = `${y}px`;
    document.body.appendChild(piece);
    const angle = Math.random() * Math.PI * 2;
    const reach = 60 + Math.random() * 180;
    piece.animate(
      [
        { transform: "translate(-50%,-50%) rotate(0deg) scale(1)", opacity: 1 },
        { transform: `translate(${Math.cos(angle) * reach}px, ${Math.sin(angle) * reach + 140}px) rotate(${Math.random() * 720 - 360}deg) scale(.4)`, opacity: 0 },
      ],
      { duration: 800 + Math.random() * 700, easing: "cubic-bezier(.15,.7,.3,1)" },
    ).onfinish = () => piece.remove();
  }
}

/** True once the element has been on screen. */
export function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setSeen(true);
      observer.disconnect();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, seen] as const;
}

/** Slides its content in the first time it is scrolled to. */
export function Reveal({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return <div ref={ref} className={`cg-reveal ${seen ? "cg-reveal-in" : ""} ${className}`} {...props} />;
}

/** Tilts a card toward the mouse and lights the spot under it. */
export const tilt = {
  onPointerMove(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || reducedMotion()) return;
    const card = event.currentTarget;
    const box = card.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    card.style.setProperty("--mx", `${x * 100}%`);
    card.style.setProperty("--my", `${y * 100}%`);
    card.style.transform = `perspective(700px) rotateX(${(0.5 - y) * 7}deg) rotateY(${(x - 0.5) * 7}deg) translateY(-3px)`;
  },
  onPointerLeave(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.transform = "";
  },
};

export function CountUp({ to }: { to: number }) {
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const [value, setValue] = useState(to);
  useEffect(() => {
    if (!seen || reducedMotion()) return;
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const done = Math.min(1, (now - start) / 900);
      setValue(Math.max(1, Math.round(to * done)));
      if (done < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [seen, to]);
  return <span ref={ref}>{value}</span>;
}

export function ScrollProgress() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (bar.current) bar.current.style.transform = `scaleX(${room > 0 ? window.scrollY / room : 0})`;
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return <div ref={bar} className="cg-progress" aria-hidden />;
}
