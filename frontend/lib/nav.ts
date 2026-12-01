// What each role sees in the Workbench. A tab appears only for the roles that work in it; the first tab is the role's home.
// This shapes the screen. The real protection is in the backend, which refuses what a role may not read or do.

export type NavKey = "queue" | "desk" | "clients" | "decisions" | "models" | "controls" | "activity" | "reports";
export interface NavTab { key: NavKey; href: string; label: string; also?: string[] }

const BASE: Record<NavKey, { href: string; also?: string[] }> = {
  queue: { href: "/workbench/queue" },
  desk: { href: "/workbench/desk" },
  clients: { href: "/workbench/clients", also: ["/workbench/portfolios", "/workbench/stocks"] },
  decisions: { href: "/workbench/decisions" },
  models: { href: "/workbench/models" },
  controls: { href: "/workbench/connections" },
  activity: { href: "/workbench/activity" },
  reports: { href: "/workbench/reports" },
};

const tab = (key: NavKey, label: string): NavTab => ({ key, label, ...BASE[key] });

/** Tabs in display order. The first one is where the role lands. */
const ROLE_TABS: Record<string, NavTab[]> = {
  ROLE_ANALYST: [tab("queue", "Research"), tab("clients", "Portfolios"), tab("models", "Models"), tab("reports", "Reports")],
  ROLE_PM: [tab("queue", "My Queue"), tab("desk", "Pre-sales desk"), tab("clients", "Portfolios"), tab("decisions", "Decisions"), tab("reports", "Reports")],
  ROLE_RM: [tab("queue", "My Queue"), tab("desk", "Pre-sales desk"), tab("clients", "Clients"), tab("decisions", "Decisions"), tab("reports", "Reports")],
  ROLE_COMPLIANCE: [tab("queue", "My Queue"), tab("decisions", "Decisions"), tab("clients", "Clients & Portfolios"), tab("models", "Models"), tab("reports", "Reports"), tab("activity", "Audit")],
  ROLE_CIO: [tab("queue", "Overview"), tab("desk", "Pre-sales desk"), tab("decisions", "Decisions"), tab("clients", "Clients & Portfolios"), tab("models", "Models"), tab("reports", "Reports")],
  ROLE_OPS: [tab("controls", "Data & Controls"), tab("queue", "My Queue"), tab("decisions", "Decisions"), tab("activity", "Activity")],
  ROLE_ADMIN: [tab("controls", "Access & Sources"), tab("models", "Models"), tab("activity", "Audit")],
};

const ALL: NavTab[] = [tab("queue", "My Queue"), tab("desk", "Pre-sales desk"), tab("clients", "Clients & Portfolios"), tab("decisions", "Decisions"), tab("models", "Models"), tab("controls", "Data & Controls"), tab("activity", "Activity & Audit"), tab("reports", "Reports")];

export const tabsFor = (role?: string | null): NavTab[] => (role && ROLE_TABS[role]) || ALL;
export const homeFor = (role?: string | null): string => tabsFor(role)[0].href;

/** Is this path inside a tab the role has? (Detail pages sit under their tab.) */
export function allowedPath(role: string | null | undefined, pathname: string): boolean {
  if (role === "ROLE_ANALYST" && pathname.startsWith("/workbench/clients/")) return false; // no individual client records for research
  return tabsFor(role).some((t) => [t.href, ...(t.also ?? [])].some((h) => pathname === h || pathname.startsWith(h + "/")));
}

/** Within the Clients & Portfolios tab: which views the role has. Analysts and PMs work at portfolio level; RMs at client level. */
export function clientViews(role?: string | null): { clients: boolean; portfolios: boolean; default: "clients" | "portfolios" } {
  if (role === "ROLE_ANALYST" || role === "ROLE_PM") return { clients: false, portfolios: true, default: "portfolios" };
  if (role === "ROLE_RM") return { clients: true, portfolios: false, default: "clients" };
  return { clients: true, portfolios: true, default: "clients" };
}
