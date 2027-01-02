import { useEffect, useRef } from "react";
import { reducedMotion } from "./effects";

type Node = { x: number; y: number; z: number; parent: number };

/** One request fanning out 1 → 3 → 9 → 27, laid out as rings in 3D. */
function cascade(): Node[] {
  const nodes: Node[] = [{ x: 0, y: -0.85, z: 0, parent: -1 }];
  let previous = [0];
  for (let depth = 1; depth <= 3; depth++) {
    const count = 3 ** depth;
    const radius = depth * 0.42;
    const next: number[] = [];
    for (let i = 0; i < count; i++) {
      const angle = ((i + 0.5) / count) * Math.PI * 2;
      next.push(nodes.length);
      nodes.push({ x: Math.cos(angle) * radius, y: -0.85 + depth * 0.55, z: Math.sin(angle) * radius, parent: previous[Math.floor(i / 3)]! });
    }
    previous = next;
  }
  return nodes;
}

/** A turning 3D service tree with requests running down it. Decoration only. */
export function HeroScene() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const nodes = cascade();
    const still = reducedMotion();
    const look = { x: 0, y: 0 };
    let width = 0;
    let height = 0;
    let frame = 0;
    let drawn = 0;

    const draw = (time: number) => {
      const turn = time / 5200 + look.x * 0.6;
      const pitch = 0.22 + look.y * 0.25;
      const size = Math.min(width * 0.36, height * 0.46);
      const points = nodes.map((node) => {
        const x = node.x * Math.cos(turn) - node.z * Math.sin(turn);
        const z = node.x * Math.sin(turn) + node.z * Math.cos(turn);
        const y = node.y * Math.cos(pitch) - z * Math.sin(pitch);
        const depth = node.y * Math.sin(pitch) + z * Math.cos(pitch);
        const scale = 3.2 / (3.2 + depth);
        return { x: width / 2 + x * size * scale, y: height * 0.46 + y * size * scale, scale };
      });
      context.clearRect(0, 0, width, height);
      nodes.forEach((node, index) => {
        const to = points[index]!;
        const from = points[node.parent];
        if (from) {
          context.strokeStyle = `rgba(255,255,255,${0.1 + to.scale * 0.14})`;
          context.lineWidth = to.scale;
          context.beginPath();
          context.moveTo(from.x, from.y);
          context.lineTo(to.x, to.y);
          context.stroke();
          const along = (time / 1100 + index * 0.137) % 1;
          context.fillStyle = "rgba(255,214,102,.9)";
          context.beginPath();
          context.arc(from.x + (to.x - from.x) * along, from.y + (to.y - from.y) * along, 1.8 * to.scale, 0, Math.PI * 2);
          context.fill();
        }
        context.fillStyle = `rgba(255,255,255,${Math.min(0.85, to.scale * 0.55)})`;
        context.beginPath();
        context.arc(to.x, to.y, (node.parent < 0 ? 9 : 4.5) * to.scale * to.scale, 0, Math.PI * 2);
        context.fill();
      });
    };

    // 30 frames a second is plenty for a slow decoration.
    const loop = (time: number) => {
      if (time - drawn >= 32) {
        draw(time);
        drawn = time;
      }
      frame = requestAnimationFrame(loop);
    };
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (still) draw(0);
    };
    const follow = (event: globalThis.PointerEvent) => {
      look.x = event.clientX / window.innerWidth - 0.5;
      look.y = event.clientY / window.innerHeight - 0.5;
    };

    const sized = new ResizeObserver(resize);
    sized.observe(canvas);
    // Off screen, stop drawing and pause the hero's CSS animations too.
    const onScreen = new IntersectionObserver(([entry]) => {
      const visible = !!entry?.isIntersecting;
      canvas.parentElement?.classList.toggle("cg-paused", !visible);
      cancelAnimationFrame(frame);
      if (visible && !still) frame = requestAnimationFrame(loop);
    });
    onScreen.observe(canvas);
    resize();
    if (!still) {
      window.addEventListener("pointermove", follow);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", follow);
      sized.disconnect();
      onScreen.disconnect();
    };
  }, []);
  return <canvas ref={ref} className="cg-scene" aria-hidden />;
}
