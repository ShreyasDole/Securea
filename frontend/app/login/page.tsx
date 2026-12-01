"use client";

import { useMemo, useState } from "react";
import { login } from "@/lib/auth-token";
import {
  ArrowRight, BarChart3, CheckCircle2, ChevronDown, Eye, EyeOff, Loader2, Lock, Mail, MessageSquareText, ShieldCheck, Sparkles, User, UserPlus,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { LogoMark } from "@/components/layout/TopBar";
import { useUser } from "@/lib/user-context";
import type { ApiUser } from "@/lib/api";
import { cn } from "@/lib/utils";

// Demo accounts and password are only shown when the frontend is built with NEXT_PUBLIC_DEMO=1.
const DEMO = process.env.NEXT_PUBLIC_DEMO === "1";
const DEMO_PASSWORD = DEMO ? "demo@123" : "";

const emailOf = (name: string) => `${name.toLowerCase().replace(/[^a-z\s]/g, "").trim().split(/\s+/).join(".")}@securea.demo`;
const shortRole = (r: string) =>
  r.replace("Relationship Manager", "RM").replace("Portfolio Manager", "PM").replace("Compliance & Risk Officer", "Compliance").replace("Operations / Data Steward", "Operations").replace("Research Analyst", "Analyst");
const initials = (n: string) => n.split(" ").map((x) => x[0]).slice(0, 2).join("");

const TINTS = [
  "from-sky-400 to-brand-500",
  "from-violet-400 to-violet-600",
  "from-emerald-400 to-emerald-600",
  "from-orange-400 to-orange-600",
  "from-rose-400 to-rose-600",
  "from-teal-400 to-teal-600",
];

type Mode = "signin" | "signup";

export default function LoginPage() {
  const { users, signIn, error: backendError } = useUser();
  const [mode, setMode] = useState<Mode>("signin");

  return (
    <div className="fixed inset-0 z-50 bg-canvas">
      <div className="grid h-full lg:grid-cols-[1.05fr_1fr]">
        <BrandPanel />
        <section className="relative flex h-full flex-col overflow-y-auto px-5 py-6 sm:px-10">
          <div className="pointer-events-none absolute inset-0 page-wash opacity-70" aria-hidden />
          <div className="relative m-auto w-full max-w-[440px] animate-rise">
            <div className="mb-5 lg:hidden">
              <LogoMark size={40} />
            </div>

            <div className="mb-5 inline-flex rounded-full border border-line bg-white p-1 shadow-chip" role="tablist" aria-label="Sign in or create an account">
              {(
                [
                  { id: "signin", label: "Sign in" },
                  { id: "signup", label: "Create account" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={mode === t.id}
                  onClick={() => setMode(t.id)}
                  className={cn(
                    "focus-ring rounded-full px-5 py-1.5 text-[13px] font-medium transition-colors",
                    mode === t.id ? "bg-brand-500 text-white shadow-glow" : "text-ink-2 hover:bg-canvas",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {mode === "signin" ? <SignIn users={users} onDone={signIn} /> : <SignUp users={users} onDone={signIn} onSwitch={() => setMode("signin")} />}

            {backendError && (
              <p className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-800">
                Can&apos;t reach the SECUREA backend. Start it with <code className="rounded bg-white/70 px-1">npm run dev</code> in <code className="rounded bg-white/70 px-1">backend/</code>.
              </p>
            )}
            <p className="mt-4 text-center text-[11px] text-ink-3">Demo environment · synthetic data</p>
          </div>
        </section>
      </div>
    </div>
  );
}

/* ─────────────── left: brand ─────────────── */

function BrandPanel() {
  return (
    <aside className="relative hidden h-full overflow-hidden bg-[#0A1B4D] text-white lg:block">
      <div className="absolute inset-0 bg-[radial-gradient(70%_55%_at_20%_0%,rgba(92,141,255,.45),transparent_70%),radial-gradient(60%_50%_at_100%_100%,rgba(47,107,255,.35),transparent_70%)]" aria-hidden />
      <div
        className="absolute inset-0 opacity-[.22]"
        style={{ backgroundImage: "radial-gradient(rgba(255,255,255,.55) 1px, transparent 1.4px)", backgroundSize: "22px 22px", maskImage: "linear-gradient(160deg, transparent 10%, black 60%)" }}
        aria-hidden
      />
      <div className="relative flex h-full flex-col justify-between gap-6 p-10 xl:p-14">
        <div className="inline-flex w-fit items-center rounded-2xl bg-white px-4 py-2 shadow-float">
          <LogoMark size={30} />
        </div>

        <div className="max-w-[520px]">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[12px] font-medium text-brand-100 backdrop-blur">
            <Sparkles size={13} /> Asset-management intelligence
          </p>
          <h1 className="text-[34px] font-semibold leading-[1.1] tracking-tight xl:text-[42px]">
            A Financial Twin you operate <span className="text-brand-300">through conversation.</span>
          </h1>
          <p className="mt-4 text-[14.5px] leading-relaxed text-white/70">
            Ask about any investor, portfolio or mandate and get answers computed from your connected systems, with the sources and the method shown every time.
          </p>

          <ul className="mt-7 space-y-3.5">
            {[
              { icon: MessageSquareText, title: "Ask in plain English", text: "From “why did it fall?” to “what if rates rise 1%?”" },
              { icon: BarChart3, title: "Numbers from code, never guessed", text: "Every figure is calculated deterministically and traceable." },
              { icon: ShieldCheck, title: "Humans stay in control", text: "SECUREA prepares proposals. It never trades or moves money." },
            ].map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex items-start gap-3.5">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">
                  <Icon size={17} className="text-brand-200" />
                </span>
                <span>
                  <span className="block text-[14px] font-medium">{title}</span>
                  <span className="block text-[13px] text-white/60">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="hidden rounded-2xl border border-white/15 bg-white/[.07] p-4 backdrop-blur-md xl:max-w-[460px] [@media(min-height:800px)]:block">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-white/50">Example</p>
          <p className="mt-1.5 text-[13.5px] text-white/90">“What happens to Fixed Income Conservative if rates rise by 1%?”</p>
          <div className="mt-3 flex items-center justify-between rounded-xl bg-white/10 px-3.5 py-2.5 text-[12.5px]">
            <span className="text-white/70">Estimated impact on direct bonds</span>
            <span className="font-semibold text-rose-300">−₹0.77 Cr · −2.7% of NAV</span>
          </div>
        </div>
      </div>
    </aside>
  );
}

/* ─────────────── sign in ─────────────── */

function SignIn({ users, onDone }: { users: ApiUser[]; onDone: (id: string) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-click demo accounts and the form both go through the real POST /api/auth/login.
  const finish = (id: string, pw: string = DEMO_PASSWORD) => {
    setBusy(id);
    setError(null);
    login(id, pw)
      .then((uid) => onDone(uid))
      .catch((err: Error) => {
        setBusy(null);
        setError(err.message);
      });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const user = users.find((u) => emailOf(u.full_name) === email.trim().toLowerCase());
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    finish(user ? user.user_id : email.trim(), password);
  };

  return (
    <div>
      <h2 className="text-[26px] font-semibold tracking-tight text-ink">Welcome back</h2>
      <p className="mt-1 text-[13.5px] text-ink-3">Sign in to your SECUREA workspace.</p>

      <form onSubmit={submit} className="mt-5 space-y-3.5" noValidate>
        <Field label="Work email" icon={Mail}>
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@securea.demo"
            className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4"
          />
        </Field>
        <Field label="Password" icon={Lock}>
          <input
            type={show ? "text" : "password"}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Your password"
            className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4"
          />
          <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} className="focus-ring rounded p-1 text-ink-3 hover:text-ink">
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </Field>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={!email || !password || !!busy}
          className="focus-ring group flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 py-3 text-[14px] font-semibold text-white shadow-glow transition hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
        >
          {busy && !error ? <Loader2 size={16} className="animate-spin" /> : null}
          Sign in
          <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
        </button>
      </form>

      {DEMO && (<>
<div className="my-5 flex items-center gap-3 text-[10.5px] font-semibold uppercase tracking-wider text-ink-4">
        <span className="h-px flex-1 bg-line" /> Demo accounts, one click <span className="h-px flex-1 bg-line" />
      </div>

      {users.length === 0 ? (
        <p className="text-center text-[12.5px] text-ink-3">Loading accounts…</p>
      ) : (
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            disabled={!!busy}
            aria-haspopup="listbox"
            aria-expanded={open}
            className="focus-ring flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-white px-3.5 py-3 text-left text-[13.5px] text-ink-2 shadow-chip transition hover:border-brand-300 disabled:opacity-60"
          >
            <span className="flex items-center gap-2">
              {busy ? <Loader2 size={15} className="animate-spin" /> : <User size={15} className="text-ink-3" />}
              {busy ? "Signing in…" : "Choose a demo account"}
            </span>
            <ChevronDown size={16} className={cn("text-ink-3 transition-transform", open && "rotate-180")} />
          </button>
          {open && (
            <ul role="listbox" aria-label="Demo accounts" className="scroll-thin absolute inset-x-0 bottom-full z-10 mb-1.5 max-h-72 overflow-y-auto rounded-xl border border-line bg-white p-1 shadow-float">
              {users.map((u, i) => (
                <li key={u.user_id} role="option" aria-selected={false}>
                  <button
                    type="button"
                    onClick={() => { setOpen(false); finish(u.user_id); }}
                    className="focus-ring flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition hover:bg-brand-50"
                  >
                    <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br text-[11px] font-semibold text-white", TINTS[i % TINTS.length])}>{initials(u.full_name)}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium leading-tight text-ink">{u.full_name}</span>
                      <span className="block truncate text-[11px] leading-tight text-ink-3">{u.role_name}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <p className="mt-4 text-center text-[11.5px] text-ink-3">
        Or type a demo email, e.g.{" "}
        <button type="button" className="focus-ring rounded font-medium text-brand-700 hover:underline" onClick={() => { if (users[0]) { setEmail(emailOf(users[0].full_name)); setPassword(DEMO_PASSWORD); } }}>
          {users[0] ? emailOf(users[0].full_name) : "name@securea.demo"}
        </button>
        , password <code className="rounded bg-brand-50 px-1">{DEMO_PASSWORD}</code>
      </p>
</>)}
    </div>
  );
}

/* ─────────────── sign up ─────────────── */

function SignUp({ users, onDone, onSwitch }: { users: ApiUser[]; onDone: (id: string) => void; onSwitch: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linked, setLinked] = useState<ApiUser | null>(null);

  const roles = useMemo(() => {
    const m = new Map<string, string>();
    users.forEach((u) => m.set(u.role_id, u.role_name));
    return [...m.entries()].map(([id, label]) => ({ id, label }));
  }, [users]);

  const strength = Math.min(4, [password.length >= 8, /[A-Z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)].filter(Boolean).length);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) return setError("Please enter your full name.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("Enter a valid work email.");
    if (!roleId) return setError("Choose your role.");
    if (password.length < 8) return setError("Use at least 8 characters for the password.");
    const match = users.find((u) => u.role_id === roleId);
    if (!match) return setError("No demo user exists for that role yet.");
    setLinked(match);
    window.setTimeout(() => onDone(match.user_id), 1700);
  };

  if (linked) {
    return (
      <div className="py-6 text-center" role="status">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-emerald-50 text-emerald-600 ring-8 ring-emerald-50/60">
          <CheckCircle2 size={28} />
        </span>
        <h2 className="mt-5 text-[24px] font-semibold tracking-tight text-ink">Welcome, {name.trim().split(" ")[0]}</h2>
        <p className="mx-auto mt-2 max-w-[340px] text-[13.5px] leading-relaxed text-ink-3">
          Your account is ready. In this demo it is linked to <span className="font-medium text-ink-2">{linked.full_name}</span> ({linked.role_name}), so you see exactly what that role can see.
        </p>
        <p className="mt-5 inline-flex items-center gap-2 text-[12.5px] text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Opening your workspace…
        </p>
      </div>
    );
  }

  return (
    <div>
      <h2 className="text-[26px] font-semibold tracking-tight text-ink">Create your account</h2>
      <p className="mt-1 text-[13.5px] text-ink-3">Get started in under a minute.</p>

      <form onSubmit={submit} className="mt-5 space-y-3.5" noValidate>
        <Field label="Full name" icon={User}>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Your name" className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4" />
        </Field>
        <Field label="Work email" icon={Mail}>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@yourfirm.com" className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4" />
        </Field>

        <div>
          <p className="mb-1.5 text-[12px] font-medium text-ink-2">Your role</p>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Your role">
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                role="radio"
                aria-checked={roleId === r.id}
                onClick={() => setRoleId(r.id)}
                className={cn(
                  "focus-ring rounded-xl border px-2 py-2 text-center text-[11.5px] font-medium leading-tight transition",
                  roleId === r.id ? "border-brand-400 bg-brand-50 text-brand-700 ring-2 ring-brand-100" : "border-line bg-white text-ink-2 hover:border-brand-300",
                )}
              >
                {shortRole(r.label)}
              </button>
            ))}
          </div>
        </div>

        <Field label="Password" icon={Lock}>
          <input type={show ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="At least 8 characters" className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-4" />
          <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} className="focus-ring rounded p-1 text-ink-3 hover:text-ink">
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </Field>
        {password && (
          <div className="-mt-2 flex items-center gap-2" aria-hidden>
            {[1, 2, 3, 4].map((n) => (
              <span key={n} className={cn("h-1 flex-1 rounded-full", n <= strength ? (strength >= 3 ? "bg-emerald-500" : "bg-amber-400") : "bg-line")} />
            ))}
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
            {error}
          </p>
        )}

        <button
          type="submit"
          className="focus-ring group flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 py-3 text-[14px] font-semibold text-white shadow-glow transition hover:bg-brand-600"
        >
          <UserPlus size={16} /> Create account
        </button>
      </form>

      <p className="mt-5 text-center text-[13px] text-ink-3">
        Already have an account?{" "}
        <button type="button" onClick={onSwitch} className="focus-ring rounded font-medium text-brand-600 hover:underline">
          Sign in
        </button>
      </p>
    </div>
  );
}

/* ─────────────── field ─────────────── */

function Field({ label, icon: Icon, children }: { label: string; icon: LucideIcon; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{label}</span>
      <span className="flex items-center gap-2.5 rounded-xl border border-line bg-white px-3.5 py-3 shadow-chip transition focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100">
        <Icon size={16} className="shrink-0 text-ink-4" />
        {children}
      </span>
    </label>
  );
}
