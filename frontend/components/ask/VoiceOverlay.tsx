"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Mic, X } from "lucide-react";
import Orb from "@/components/ui/Orb";

const DEMO_PHRASE = "Analyse my portfolio";

type Rec = { start(): void; stop(): void; onresult: ((e: any) => void) | null; onerror: (() => void) | null; onend: (() => void) | null; interimResults: boolean; lang: string };

/** Voice input (CV-02). Uses the browser's speech recognition when present, otherwise plays a demo phrase. */
export default function VoiceOverlay({ onClose, onDone }: { onClose: () => void; onDone: (text: string) => void }) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"live" | "demo">("live");
  const finalText = useRef("");

  useEffect(() => {
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    let timer: ReturnType<typeof setInterval> | undefined;
    let rec: Rec | undefined;

    const demo = () => {
      setMode("demo");
      let i = 0;
      timer = setInterval(() => {
        i += 1;
        setText(DEMO_PHRASE.slice(0, i));
        finalText.current = DEMO_PHRASE.slice(0, i);
        if (i >= DEMO_PHRASE.length) {
          clearInterval(timer);
          setTimeout(() => onDone(DEMO_PHRASE), 700);
        }
      }, 70);
    };

    if (Ctor) {
      rec = new Ctor() as Rec;
      rec.lang = "en-IN";
      rec.interimResults = true;
      rec.onresult = (e: any) => {
        const t = Array.from(e.results as ArrayLike<any>).map((r) => r[0].transcript).join("");
        finalText.current = t;
        setText(t);
      };
      rec.onerror = demo;
      rec.onend = () => { if (finalText.current) onDone(finalText.current); };
      try { rec.start(); } catch { demo(); }
    } else {
      demo();
    }
    return () => {
      if (timer) clearInterval(timer);
      if (rec) { rec.onend = null; rec.onerror = null; try { rec.stop(); } catch {} }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Voice input"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 grid place-items-center bg-white/80 backdrop-blur-xl"
    >
      <button onClick={onClose} aria-label="Close voice input" className="focus-ring absolute right-6 top-6 grid h-11 w-11 place-items-center rounded-full border border-line bg-white shadow-chip hover:bg-canvas">
        <X size={18} />
      </button>
      <div className="flex flex-col items-center px-6 text-center">
        <Orb size={120} state="listening" />
        <p className="mt-2 flex items-center gap-2 text-sm font-medium text-brand-600"><Mic size={15} /> Listening…</p>
        <p className="mt-5 min-h-[40px] max-w-xl text-2xl font-medium tracking-tight text-ink">{text || <span className="text-ink-4">Say something like “Which sectors are driving performance?”</span>}</p>
        {mode === "demo" && <p className="mt-3 text-xs text-ink-4">Speech recognition isn’t available in this browser, so this plays a demo phrase.</p>}
        <button
          onClick={() => (finalText.current ? onDone(finalText.current) : onClose())}
          className="focus-ring mt-8 rounded-full bg-brand-500 px-6 py-2.5 text-sm font-medium text-white shadow-glow hover:bg-brand-600"
        >
          {finalText.current ? "Send" : "Cancel"}
        </button>
      </div>
    </motion.div>
  );
}
