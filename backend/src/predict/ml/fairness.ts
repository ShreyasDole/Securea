// ME-10 / GV-24: no model may use a protected attribute (gender, religion, location, age, ...).
// A feature name is protected when, after normalising to snake_case, it equals a protected name, starts with
// "<protected>_", or ends with "_<protected>" (so "age_years" and "client_gender" are caught, while
// "account_age_months" or "average_balance" are not).
import { PROTECTED_FEATURES } from "../types.js";

const norm = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Direct proxies for protected attributes that are not in PROTECTED_FEATURES verbatim. */
const EXTRA_PROXIES = ["marital", "marriage", "married", "spouse", "gender", "religion", "pincode", "ethnic"];

export function protectedFeaturesIn(featureNames: string[]): string[] {
  return featureNames.filter((f) => {
    const n = norm(f);
    // Long protected names (and proxies such as marital/marriage) match as substrings; short ones (age, sex, city, state) as the whole name or its first/last word.
    return (
      PROTECTED_FEATURES.some((p) => (p.length > 5 ? n.includes(p.replace(/_/g, "")) || n.includes(p) : n === p || n.startsWith(`${p}_`) || n.endsWith(`_${p}`))) ||
      EXTRA_PROXIES.some((p) => n.includes(p))
    );
  });
}

/** Throws (statusCode 400) listing every protected feature found. */
export function assertNoProtected(featureNames: string[]): void {
  const bad = protectedFeaturesIn(featureNames);
  if (bad.length) {
    throw Object.assign(new Error(`Protected attributes cannot be model features: ${bad.join(", ")}`), { statusCode: 400 });
  }
}
