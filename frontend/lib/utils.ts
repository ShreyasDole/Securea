import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Amounts in this prototype are stored in lakhs (1 Cr = 100 L). */
export function inr(lakhs: number): string {
  if (Math.abs(lakhs) >= 100) return `₹${(lakhs / 100).toFixed(2)} Cr`;
  return `₹${lakhs.toFixed(1)} L`;
}

export function pct(n: number, digits = 1): string {
  return `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}
