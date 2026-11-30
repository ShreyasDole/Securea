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
      <motion.img
        src="/logo-mark.png"
        alt="SECUREA assistant"
        className="relative object-contain"
        style={{ width: size * 0.705, height: size }}
        animate={{ y: [0, -5, 0], scale: state === "thinking" ? [1, 1.06, 1] : 1 }}
        transition={{ duration: state === "thinking" ? 1 : 5, repeat: Infinity, ease: "easeInOut" }}
      />
    </div>
  );
}
