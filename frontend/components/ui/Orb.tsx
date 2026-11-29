"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export type OrbState = "idle" | "thinking" | "listening";

/** The blue sphere from the reference. Breathes at rest, pulses while thinking or listening. */
export default function Orb({ size = 84, state = "idle", className }: { size?: number; state?: OrbState; className?: string }) {
  const active = state !== "idle";
  return (
    <div className={cn("relative grid place-items-center", className)} style={{ width: size * 2, height: size * 2 }}>
      <motion.span
        aria-hidden
        className="absolute rounded-full bg-brand-400/30 blur-2xl"
        style={{ width: size * 1.6, height: size * 1.6 }}
        animate={{ scale: active ? [1, 1.25, 1] : [1, 1.08, 1], opacity: active ? [0.6, 1, 0.6] : [0.5, 0.7, 0.5] }}
        transition={{ duration: active ? 1.4 : 4, repeat: Infinity, ease: "easeInOut" }}
      />
      {state === "listening" &&
        [0, 1].map((i) => (
          <motion.span
            key={i}
            aria-hidden
            className="absolute rounded-full border border-brand-400/50"
            style={{ width: size, height: size }}
            animate={{ scale: [1, 1.9], opacity: [0.6, 0] }}
            transition={{ duration: 1.8, repeat: Infinity, delay: i * 0.9, ease: "easeOut" }}
          />
        ))}
      <motion.div
        role="img"
        aria-label="SECUREA assistant"
        className="relative rounded-full"
        style={{
          width: size,
          height: size,
          background:
            "radial-gradient(circle at 34% 28%, #9DBBFF 0%, #4C86FF 28%, #1F55E6 62%, #1638A8 100%)",
          boxShadow:
            "inset -6px -10px 18px rgba(10,30,120,.45), inset 4px 6px 12px rgba(255,255,255,.35), 0 18px 32px -10px rgba(31,85,230,.6)",
        }}
        animate={{ y: [0, -5, 0], scale: state === "thinking" ? [1, 1.06, 1] : 1 }}
        transition={{ duration: state === "thinking" ? 1 : 5, repeat: Infinity, ease: "easeInOut" }}
      />
    </div>
  );
}
