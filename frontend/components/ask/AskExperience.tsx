"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle, ArrowUp, Check, ChevronDown, Clock, Copy, FileText, Maximize2, Mic, Minimize2, Paperclip, Plus, SquarePen, ThumbsDown, ThumbsUp, X,
  BarChart3, ScanSearch, ShieldCheck, Upload, WifiOff,
} from "lucide-react";
import Orb from "@/components/ui/Orb";
import Dots from "@/components/ui/Dots";
import BlockView from "./Blocks";
import Markdown from "./Markdown";
import VoiceOverlay from "./VoiceOverlay";
import HistoryDrawer from "./HistoryDrawer";
import { uploadDocument } from "@/lib/api-write";
import { API_URL, api, apiSend, streamChat, type AgentEvent, type StoredMessage } from "@/lib/api";
import { useUser } from "@/lib/user-context";
import type { Block, Source } from "@/lib/blocks";
import { cn, uid } from "@/lib/utils";

interface Msg {
  id: string;
  role: "user" | "assistant" | "note";
  text: string;
  attachments?: { name: string; docId?: string }[];
  steps: string[];
  blocks: Block[];
  sources: Source[];
  followUps: string[];
  status: "streaming" | "done" | "error";
  engine?: string;
  error?: string;
  /** Id of the stored message (app.messages), once the server has persisted it. */
  serverId?: number;
  feedback?: number | null;
  remembered?: boolean;
}

const CHIPS = [
  { label: "Analyse my portfolio", icon: BarChart3, tint: "from-sky-400 to-brand-500" },
  { label: "How has it performed over the last year?", icon: ScanSearch, tint: "from-violet-400 to-violet-600" },
  { label: "Check it against the mandate", icon: ShieldCheck, tint: "from-emerald-400 to-emerald-600" },
  { label: "Upload a statement", icon: Upload, tint: "from-orange-400 to-orange-600" },
];

/** A file the user picked: uploaded as soon as it is chosen, so the message can carry the stored document's id. */
interface Attachment {
  key: string;
  name: string;
  status: "uploading" | "done" | "error";
  progress: number;
  docId?: string;
  note?: string;
}

const initials = (n: string) => n.split(" ").map((x) => x[0]).slice(0, 2).join("");

export default function AskExperience() {
  const { userId, me, error } = useUser();
  const [investorId, setInvestorId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  // The persisted conversation this thread belongs to; the server creates one on the first turn.
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [voice, setVoice] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Switching the signed-in user clears the conversation: the new user has different access.
  useEffect(() => {
    abortRef.current?.abort();
    setMsgs([]);
    setConversationId(null);
    setInvestorId(null);
  }, [userId]);

  useEffect(() => {
    if (me && !investorId) setInvestorId(me.investors[0]?.investor_id ?? null);
  }, [me, investorId]);

  const investor = me?.investors.find((i) => i.investor_id === investorId) ?? null;
  const started = msgs.length > 0;
  const busy = msgs.some((m) => m.role === "assistant" && m.status === "streaming");

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs]);

  const patch = useCallback((id: string, fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === id ? fn(m) : m))), []);

  const uploading = attachments.some((a) => a.status === "uploading");
  const ready = attachments.filter((a) => a.status === "done");

  const addFiles = useCallback(
    (files: File[]) => {
      for (const f of files.slice(0, 5)) {
        const key = uid();
        setAttachments((all) => [...all, { key, name: f.name, status: "uploading", progress: 0 }]);
        const change = (fn: (a: Attachment) => Attachment) => setAttachments((all) => all.map((a) => (a.key === key ? fn(a) : a)));
        uploadDocument(f, userId, (progress) => change((a) => ({ ...a, progress })))
          .then((d) => change((a) => ({ ...a, status: "done", progress: 100, docId: d.id, note: d.duplicate ? `Already uploaded as ${d.id}` : `${d.id}: ${d.docType.replace(/_/g, " ").toLowerCase()}` })))
          .catch((e) => change((a) => ({ ...a, status: "error", note: e.message })));
      }
    },
    [userId],
  );

  const send = useCallback(
    async (textArg?: string) => {
      const text = (textArg ?? input).trim();
      if ((!text && !ready.length) || busy || uploading) return;
      const sent = ready.map((a) => ({ name: a.name, docId: a.docId }));
      const query = text || (sent.length > 1 ? "Review these documents" : "Review this document");
      const id = uid();

      setMsgs((all) => [
        ...all,
        { id: uid(), role: "user", text: query, attachments: sent, steps: [], blocks: [], sources: [], followUps: [], status: "done" },
        { id, role: "assistant", text: "", steps: [], blocks: [], sources: [], followUps: [], status: "streaming" },
      ]);
      setInput("");
      setPicked(null);
      setAttachments([]);

      // A message with attachments carries their stored ids; the agent compares them with the Twin.
      const ctl = new AbortController();
      abortRef.current = ctl;
      const onEvent = (e: AgentEvent) => {
        if (e.type === "conversation") setConversationId(e.id);
        patch(id, (m) => {
          switch (e.type) {
            case "step": return { ...m, steps: [...m.steps, e.text] };
            case "block": return { ...m, blocks: [...m.blocks, e.block] };
            case "text": return { ...m, text: m.text + e.delta };
            case "sources": return { ...m, sources: e.sources };
            case "followups": return { ...m, followUps: e.items };
            case "error": return { ...m, error: e.message };
            case "done": return { ...m, status: "done", engine: e.engine };
            case "message": return { ...m, serverId: e.id };
            default: return m;
          }
        });
      };
      try {
        await streamChat({ userId, message: query, investorId: investorId ?? undefined, documentIds: sent.map((a) => a.docId!).filter(Boolean), conversationId: conversationId ?? undefined }, onEvent, ctl.signal);
        patch(id, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
      } catch (e: any) {
        if (e.name === "AbortError") return;
        patch(id, (m) => ({ ...m, status: "error", error: e.message || "Could not reach the SECUREA backend." }));
      }
    },
    [input, ready, uploading, busy, userId, investorId, conversationId, patch],
  );

  // UI-27: suggested questions from the user's open alerts and next-best actions; the static chips are the fallback.
  const [suggested, setSuggested] = useState<string[]>([]);
  useEffect(() => {
    if (!ready) return;
    api<{ suggestions: string[] }>("/api/ask/suggestions", userId).then((r) => setSuggested(r.suggestions ?? [])).catch(() => setSuggested([]));
  }, [ready, userId]);
  const chips = suggested.length
    ? [...suggested.slice(0, 3).map((label, i) => ({ ...CHIPS[i % 3], label })), CHIPS[3]]
    : CHIPS;

  const chooseChip = (label: string) => {
    if (label === "Upload a statement") {
      fileRef.current?.click();
      return;
    }
    setPicked(label);
    setInput(label);
    inputRef.current?.focus();
  };

  // /?ask=... (from the portfolio brief's decision buttons) sends that prompt once the user is loaded, then clears the URL.
  const askedRef = useRef(false);
  useEffect(() => {
    if (askedRef.current || !me) return;
    const ask = new URLSearchParams(window.location.search).get("ask");
    if (!ask) return;
    askedRef.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    setTimeout(() => send(ask), 80);
  }, [me, send]);

  const newConversation = () => {
    abortRef.current?.abort();
    setMsgs([]);
    setConversationId(null);
    setInput("");
    setPicked(null);
    setAttachments([]);
  };

  /** Restores a stored conversation in full (text, blocks, sources, feedback) from the API. */
  const openConversation = async (id: string) => {
    abortRef.current?.abort();
    try {
      const { conversation, messages } = await api<{ conversation: { id: string; investor_id: string | null }; messages: StoredMessage[] }>(`/api/conversations/${encodeURIComponent(id)}`, userId);
      setConversationId(conversation.id);
      if (conversation.investor_id && me?.investors.some((i) => i.investor_id === conversation.investor_id)) setInvestorId(conversation.investor_id);
      setMsgs(messages.map((m): Msg => ({ id: uid(), serverId: m.id, role: m.role, text: m.text, steps: [], blocks: m.blocks ?? [], sources: m.sources ?? [], followUps: [], status: "done", engine: m.engine ?? undefined, feedback: m.feedback })));
    } catch (e: any) {
      setMsgs([{ id: uid(), role: "note", text: `Could not open that conversation: ${e.message}`, steps: [], blocks: [], sources: [], followUps: [], status: "done" }]);
    }
  };

  /** Thumbs up/down on a stored answer; clicking the same thumb again clears it. */
  const rate = async (m: Msg, value: 1 | -1) => {
    if (!conversationId || m.serverId == null) return;
    const next = m.feedback === value ? null : value;
    patch(m.id, (x) => ({ ...x, feedback: next }));
    await apiSend(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${m.serverId}/feedback`, userId, "POST", { value: next }).catch(() => patch(m.id, (x) => ({ ...x, feedback: m.feedback })));
  };

  /** "Remember this": stores the answer as user-provided context for later answers. */
  const rememberMsg = async (m: Msg) => {
    if (!conversationId || m.serverId == null || m.remembered) return;
    await apiSend(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${m.serverId}/remember`, userId, "POST", {})
      .then(() => patch(m.id, (x) => ({ ...x, remembered: true })))
      .catch(() => {});
  };

  const switchInvestor = (id: string) => {
    setPickerOpen(false);
    if (id === investorId) return;
    setInvestorId(id);
    const next = me?.investors.find((i) => i.investor_id === id);
    if (started && next)
      setMsgs((m) => [...m, { id: uid(), role: "note", text: `Context switched to ${next.investor_name}`, steps: [], blocks: [], sources: [], followUps: [], status: "done" }]);
  };

  const last = [...msgs].reverse().find((m) => m.role === "assistant");
  const followUps = last && last.status === "done" ? last.followUps : [];

  return (
    <div className="relative mx-auto flex min-h-[calc(100vh-56px)] max-w-[1400px] items-center justify-center px-4 pb-8 pt-2">
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.xlsx"
        multiple
        className="sr-only"
        aria-label="Attach financial documents"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) {
            addFiles(files);
            inputRef.current?.focus();
          }
          e.target.value = "";
        }}
      />

      <motion.section
        layout
        transition={{ type: "spring", stiffness: 220, damping: 30 }}
        aria-label="Ask SECUREA"
        className={cn(
          "relative flex w-full flex-col rounded-[24px] border border-white bg-white shadow-float",
          started ? (wide ? "h-[calc(100vh-84px)] max-w-[1040px]" : "h-[calc(100vh-84px)] max-w-[760px]") : "max-w-[580px]",
        )}
      >
        {!started && (
          <>
            <Dots side="right" className="absolute right-full top-1/2 hidden -translate-y-1/2 lg:block" />
            <Dots side="left" className="absolute left-full top-1/2 hidden -translate-y-1/2 lg:block" />
          </>
        )}

        {/* header */}
        <div className="flex items-center justify-between gap-3 px-5 pb-1 pt-4">
          <h1 className="text-[15px] font-semibold tracking-tight text-ink">{started ? "Ask SECUREA" : "SECUREA"}</h1>
          <div className="flex items-center gap-1.5">
            {me && me.investors.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setPickerOpen((v) => !v)}
                  aria-haspopup="listbox"
                  aria-expanded={pickerOpen}
                  className="focus-ring flex items-center gap-2 rounded-full border border-line bg-canvas px-3 py-1.5 text-xs font-medium text-ink-2 hover:bg-brand-50"
                >
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-brand-100 text-[10px] font-semibold text-brand-700">
                    {investor ? initials(investor.investor_name) : "â€”"}
                  </span>
                  <span className="max-w-[160px] truncate">{investor?.investor_name ?? "Select investor"}</span>
                  <ChevronDown size={13} />
                </button>
                <AnimatePresence>
                  {pickerOpen && (
                    <motion.ul
                      role="listbox"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      className="scroll-thin absolute right-0 z-20 mt-2 max-h-72 w-64 overflow-y-auto rounded-2xl border border-line bg-white p-1.5 shadow-float"
                    >
                      {me.investors.map((i) => (
                        <li key={i.investor_id}>
                          <button
                            role="option"
                            aria-selected={i.investor_id === investorId}
                            onClick={() => switchInvestor(i.investor_id)}
                            className="focus-ring flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-brand-50"
                          >
                            <span className="flex-1">
                              <span className="block text-[12.5px] font-medium text-ink">{i.investor_name}</span>
                              <span className="block text-[11px] text-ink-3">{i.investor_id} Â· {i.investor_classification}</span>
                            </span>
                            {i.investor_id === investorId && <Check size={15} className="text-brand-600" />}
                          </button>
                        </li>
                      ))}
                    </motion.ul>
                  )}
                </AnimatePresence>
              </div>
            )}
            <IconBtn label="Conversation history" onClick={() => setHistoryOpen(true)}><Clock size={17} /></IconBtn>
            {started && <IconBtn label="New conversation" onClick={newConversation}><SquarePen size={17} /></IconBtn>}
            {started && (
              <IconBtn label={wide ? "Narrow view" : "Expand view"} onClick={() => setWide((w) => !w)} className="hidden md:grid">
                {wide ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </IconBtn>
            )}
          </div>
        </div>

        {/* body */}
        {!started ? (
          <div className="flex flex-col items-center px-6 pt-2">
            <Orb size={84} />
            {error && !me ? (
              <div className="-mt-3 flex max-w-sm items-start gap-2 rounded-2xl bg-rose-50 px-3.5 py-2.5 text-[12px] text-rose-700" role="alert">
                <WifiOff size={14} className="mt-0.5 shrink-0" />
                <span>Can't reach the SECUREA backend at {API_URL}. Start it with <code className="rounded bg-white/70 px-1">npm run dev</code> in <code className="rounded bg-white/70 px-1">backend/</code>.</span>
              </div>
            ) : (
              <p className="-mt-3 text-center text-[13.5px] text-ink-3">
                {investor ? <>Ask about <span className="text-ink-2">{investor.investor_name}</span>, upload a statement, or check a mandate.</> : me ? "No investors are assigned to your role. Ask about a strategy or the firm instead." : "Connectingâ€¦"}
              </p>
            )}
            <div className="mt-4 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2" role="group" aria-label="Suggested prompts">
              {chips.map(({ label, icon: Icon, tint }) => (
                <button
                  key={label}
                  onClick={() => chooseChip(label)}
                  className={cn(
                    "focus-ring flex items-center gap-3 rounded-2xl border bg-white px-3.5 py-3 text-left text-[13px] font-medium text-ink shadow-chip transition hover:-translate-y-0.5 hover:border-brand-300",
                    picked === label ? "border-brand-400 ring-2 ring-brand-100" : "border-line",
                  )}
                >
                  <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white shadow-md", tint)}>
                    <Icon size={15} />
                  </span>
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="scroll-thin flex-1 overflow-y-auto px-6 pb-4" aria-live="polite">
            <div className="mx-auto max-w-[680px] space-y-6 pt-3">
              {msgs.map((m) => (
                <MessageView key={m.id} m={m} onRate={(v) => rate(m, v)} onRemember={() => rememberMsg(m)} />
              ))}
              {followUps.length > 0 && !busy && (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-wrap gap-2 pl-11">
                  {followUps.map((f) => (
                    <button key={f} onClick={() => send(f)} className="focus-ring rounded-full border border-line bg-white px-3.5 py-1.5 text-[12px] text-ink-2 shadow-chip transition hover:border-brand-300 hover:text-brand-700">
                      {f}
                    </button>
                  ))}
                </motion.div>
              )}
              <div ref={bottom} />
            </div>
          </div>
        )}

        {/* input */}
        <div className="px-4 pb-4 pt-3">
          <div className={cn("mx-auto", started && "max-w-[680px]")}>
            {attachments.length > 0 && (
              <ul className="mb-2 flex flex-wrap gap-2" aria-label="Attached documents">
                {attachments.map((a) => (
                  <li key={a.key} className={cn("w-fit max-w-full overflow-hidden rounded-2xl border bg-white text-xs text-ink-2 shadow-chip", a.status === "error" ? "border-rose-200" : "border-line")}>
                    <div className="flex items-center gap-2 py-1 pl-3 pr-1.5">
                      {a.status === "error" ? <AlertTriangle size={14} className="text-rose-500" /> : <FileText size={14} className="text-brand-600" />}
                      <span className="max-w-[200px] truncate">{a.name}</span>
                      <span className={cn("text-[10.5px]", a.status === "error" ? "text-rose-600" : "text-ink-3")}>
                        {a.status === "uploading" ? `${a.progress}%` : a.note}
                      </span>
                      <button onClick={() => setAttachments((all) => all.filter((x) => x.key !== a.key))} aria-label={`Remove ${a.name}`} className="focus-ring grid h-5 w-5 place-items-center rounded-full hover:bg-canvas"><X size={12} /></button>
                    </div>
                    {a.status === "uploading" && (
                      <div className="h-1 bg-canvas" role="progressbar" aria-valuenow={a.progress} aria-valuemin={0} aria-valuemax={100}>
                        <div className="h-full bg-brand-500 transition-[width]" style={{ width: `${a.progress}%` }} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(e) => { e.preventDefault(); send(); }}
              className={cn(
                "flex items-center gap-2 rounded-full border bg-canvas p-1.5 transition",
                input ? "border-brand-400 bg-white ring-4 ring-brand-100/70" : "border-line focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100/70",
              )}
            >
              <button type="button" onClick={() => fileRef.current?.click()} aria-label="Attach a file" className="focus-ring grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-ink-2 shadow-chip transition hover:text-brand-600">
                <Paperclip size={16} />
              </button>
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => { setInput(e.target.value); setPicked(null); }}
                placeholder={started ? "Ask a follow-upâ€¦" : "Ask me anythingâ€¦"}
                aria-label="Ask SECUREA"
                className="min-w-0 flex-1 bg-transparent px-2 text-[13.5px] text-ink outline-none placeholder:text-ink-4"
              />
              <button type="button" onClick={() => setVoice(true)} aria-label="Use voice" className="focus-ring grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-ink-2 shadow-chip transition hover:text-brand-600">
                <Mic size={16} />
              </button>
              <button
                type="submit"
                disabled={(!input.trim() && !ready.length) || busy || uploading}
                aria-label="Send"
                className="focus-ring grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-500 text-white shadow-glow transition hover:bg-brand-600 disabled:bg-brand-200 disabled:shadow-none"
              >
                <ArrowUp size={17} />
              </button>
            </form>
            {started && (
              <p className="mt-2 text-center text-[10.5px] text-ink-4">
                Demo data. Every figure comes from the calculation engine; SECUREA explains it and shows its sources.
              </p>
            )}
          </div>
        </div>
      </motion.section>

      <AnimatePresence>
        {voice && (
          <VoiceOverlay
            onClose={() => setVoice(false)}
            onDone={(t) => { setVoice(false); if (t) send(t); }}
          />
        )}
      </AnimatePresence>
      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onPick={(id) => { setHistoryOpen(false); openConversation(id); }}
        userId={userId}
        activeId={conversationId}
        onNew={() => { setHistoryOpen(false); newConversation(); }}
      />
    </div>
  );
}

function IconBtn({ label, onClick, children, className }: { label: string; onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className={cn("focus-ring grid h-9 w-9 place-items-center rounded-full text-ink-3 transition hover:bg-canvas hover:text-ink", className)}>
      {children}
    </button>
  );
}

function MessageView({ m, onRate, onRemember }: { m: Msg; onRate: (v: 1 | -1) => void; onRemember: () => void }) {
  const [showSources, setShowSources] = useState(false);
  const [copied, setCopied] = useState(false);

  if (m.role === "note") {
    return (
      <div className="flex items-center gap-3 text-xs text-ink-3">
        <span className="h-px flex-1 bg-line" />{m.text}<span className="h-px flex-1 bg-line" />
      </div>
    );
  }
  if (m.role === "user") {
    return (
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col items-end gap-1.5">
        {(m.attachments ?? []).map((a) => (
          <span key={a.docId ?? a.name} className="flex items-center gap-2 rounded-2xl border border-line bg-white px-3 py-2 text-xs text-ink-2 shadow-chip">
            <FileText size={14} className="text-brand-600" />{a.name}
          </span>
        ))}
        <p className="max-w-[85%] rounded-3xl rounded-br-lg bg-brand-500 px-4 py-2.5 text-[13.5px] text-white shadow-glow">{m.text}</p>
      </motion.div>
    );
  }

  const streaming = m.status === "streaming";
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex gap-3">
      <div className="mt-0.5 shrink-0">
        <Orb size={14} state={streaming ? "thinking" : "idle"} className="!h-8 !w-8" />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        {streaming && m.steps.length === 0 && <p className="flex items-center gap-2 text-[12px] text-brand-600"><span className="h-2 w-2 animate-pulse rounded-full bg-brand-500" />Thinkingâ€¦</p>}
        {m.steps.length > 0 &&
          (streaming ? (
            <ul className="space-y-1" aria-label="Progress">
              {m.steps.map((s, i) => {
                const active = i === m.steps.length - 1 && !m.text;
                return (
                  <li key={i} className={cn("flex items-center gap-2 text-[12px]", active ? "text-brand-600" : "text-ink-3")}>
                    {active ? <span className="h-2 w-2 animate-pulse rounded-full bg-brand-500" /> : <Check size={12} className="text-emerald-600" />}
                    {s}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[11px] text-ink-3">{m.steps.length} step{m.steps.length > 1 ? "s" : ""} Â· {m.steps.join(" â†’ ")}</p>
          ))}

        {m.blocks.map((b, i) => (
          <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
            <BlockView block={b} />
          </motion.div>
        ))}

        {m.text && <Markdown text={m.text} />}

        {m.error && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-[12px] text-rose-700" role="alert">
            {m.status === "error" ? m.error : `Note: ${m.error}`}
          </p>
        )}

        {m.status === "done" && (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] text-ink-3">
              {m.sources.length > 0 && (
                <button onClick={() => setShowSources((v) => !v)} aria-expanded={showSources} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-1 font-medium text-ink-2 hover:border-brand-300">
                  <Plus size={12} className={cn("transition-transform", showSources && "rotate-45")} /> {m.sources.length} sources
                </button>
              )}
              {m.engine && <span>{m.engine === "gemini" ? "Gemini" : m.engine === "offline" ? "Built-in planner" : "Demo"}</span>}
              <span className="ml-auto flex items-center gap-0.5">
                <button
                  aria-label="Copy answer"
                  onClick={() => { navigator.clipboard?.writeText(m.text.replace(/\*\*/g, "")); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
                  className="focus-ring grid h-7 w-7 place-items-center rounded-full hover:bg-canvas"
                >
                  {copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                </button>
                {m.serverId != null && (
                  <button aria-label="Remember this" title="Remember this for future answers" onClick={onRemember} disabled={m.remembered} className="focus-ring rounded-full px-2 py-1 hover:bg-canvas disabled:text-emerald-600">
                    {m.remembered ? "Remembered" : "Remember this"}
                  </button>
                )}
                <button aria-label="Helpful" aria-pressed={m.feedback === 1} disabled={m.serverId == null} onClick={() => onRate(1)} className={cn("focus-ring grid h-7 w-7 place-items-center rounded-full hover:bg-canvas", m.feedback === 1 && "text-emerald-600")}><ThumbsUp size={14} /></button>
                <button aria-label="Not helpful" aria-pressed={m.feedback === -1} disabled={m.serverId == null} onClick={() => onRate(-1)} className={cn("focus-ring grid h-7 w-7 place-items-center rounded-full hover:bg-canvas", m.feedback === -1 && "text-rose-600")}><ThumbsDown size={14} /></button>
              </span>
            </div>
            <AnimatePresence>
              {showSources && (
                <motion.ul initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="grid gap-2 sm:grid-cols-2">
                    {m.sources.map((s) => (
                      <li key={s.label} className="rounded-xl border border-line bg-canvas/60 px-3 py-2">
                        <p className="text-[12px] font-medium text-ink">{s.label}</p>
                        <p className="text-[11px] text-ink-3">{s.detail}</p>
                      </li>
                    ))}
                  </div>
                </motion.ul>
              )}
            </AnimatePresence>
          </>
        )}
      </div>
    </motion.div>
  );
}
