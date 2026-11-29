"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * Halftone dot field: dots shrink and fade away from the `side` edge.
 * Interactive: dots are pushed away from the cursor and spring back.
 * Canvas-drawn; listens on window so the field can stay pointer-events-none.
 */
export default function Dots({
  side = "left",
  cols = 12,
  rows = 22,
  gap = 16,
  className,
}: {
  side?: "left" | "right";
  cols?: number;
  rows?: number;
  gap?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = cols * gap;
    const h = rows * gap;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);

    type Dot = { hx: number; hy: number; ox: number; oy: number; r: number; o: number };
    const dots: Dot[] = [];
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const t = side === "left" ? 1 - c / cols : c / cols;
        const v = Math.abs(r - rows / 2) / (rows / 2);
        const s = t * (1 - v * v);
        if (s < 0.06) continue;
        dots.push({ hx: c * gap + gap / 2, hy: r * gap + gap / 2, ox: 0, oy: 0, r: 0.9 + s * 3.8, o: 0.3 + s * 0.7 });
      }
    }

    // The mouse is eased too, so the field glides instead of snapping.
    const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999 };
    const RADIUS = 110;
    const PUSH = 9; // max px a dot drifts
    const onMove = (e: MouseEvent) => {
      const b = canvas.getBoundingClientRect();
      const x = e.clientX - b.left;
      const y = e.clientY - b.top;
      if (mouse.tx < -999) { mouse.x = x; mouse.y = y; }
      mouse.tx = x;
      mouse.ty = y;
    };
    const onLeave = () => { mouse.tx = mouse.ty = -9999; };
    window.addEventListener("mousemove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#2F6BFF";
      mouse.x += (mouse.tx - mouse.x) * 0.12;
      mouse.y += (mouse.ty - mouse.y) * 0.12;
      for (const d of dots) {
        let tx = 0, ty = 0;
        if (!reduce) {
          const dx = d.hx - mouse.x;
          const dy = d.hy - mouse.y;
          const dist = Math.hypot(dx, dy);
          if (dist < RADIUS && dist > 0.01) {
            const k = 1 - dist / RADIUS;
            const f = k * k * (3 - 2 * k) * PUSH; // smoothstep falloff
            tx = (dx / dist) * f;
            ty = (dy / dist) * f;
          }
        }
        d.ox += (tx - d.ox) * 0.07; // slow ease, no spring bounce
        d.oy += (ty - d.oy) * 0.07;
        ctx.globalAlpha = d.o;
        ctx.beginPath();
        ctx.arc(d.hx + d.ox, d.hy + d.oy, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("mousemove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, [side, cols, rows, gap]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      style={{ width: cols * gap, height: rows * gap }}
      className={cn("pointer-events-none select-none", className)}
    />
  );
}
