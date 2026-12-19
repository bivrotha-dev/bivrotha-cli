import { type Args, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import type { Ctx } from "../ctx.ts";
import { client, type Fetch } from "../http.ts";
import type { Check } from "./doctor.ts";

const USAGE = `bivrotha deprecations [--days N]
  The deprecated routes, parameters, fields and event names your org still uses (GET /api/v1/deprecations):
  what, calls in the window, last seen, by whom, what to use instead and when it goes. Soonest sunset first.
  --days   window in days, 1 to 90 (default 30)
  Nothing is reported for SDK symbols: they warn in your own logs (BV-DEP-NNNN, see the deprecation policy).
  \`bivrotha doctor\` has the same check and fails when a sunset is under 30 days away.`;

export interface DeprecationReport {
  windowDays: number;
  items: {
    kind: string;
    key: string;
    count: number;
    lastSeenAt: string;
    lastActor: string | null;
    successor: string;
    since: string;
    sunset: string;
    daysLeft: number;
  }[];
  sdkVersions: { sdk: string; version: string; status: string }[];
  clean: boolean;
}

/** A sunset closer than this many days turns the doctor check from warn to fail. */
export const FAIL_WITHIN_DAYS = 30;

/** `--days N` or `--days=N` (1 to 90); undefined when not given. */
export function daysOf(a: Args): number | undefined {
  // `--days` is not a registered value flag, so `--days 7` leaves the 7 as the first argument
  const raw = str(a, "--days") ?? (has(a, "--days") ? a.pos[1] : undefined);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 90)
    throw usage("--days takes a whole number from 1 to 90");
  return n;
}

/**
 * The doctor row: pass when nothing deprecated is in use, warn naming each key with its count,
 * successor and sunset, fail when a sunset is under 30 days away. `skip` without a login or an
 * org, or when the server has no such route.
 */
export async function deprecationCheck(ctx: Ctx, f: Fetch): Promise<Check> {
  const check = "deprecations";
  if (!ctx.token) return { check, status: "skip", detail: "needs a token" };
  if (!ctx.org) return { check, status: "skip", detail: "needs an org" };
  let r: DeprecationReport;
  try {
    r = (await client(ctx, f).mgmt("GET", "deprecations", {
      query: { days: 30 },
    })) as DeprecationReport;
  } catch (e) {
    return {
      check,
      status: "skip",
      detail: `not reachable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const items = Array.isArray(r?.items) ? r.items : [];
  const old = (r?.sdkVersions ?? []).filter((s) => s.status === "below_min_supported");
  if (!items.length && !old.length)
    return { check, status: "pass", detail: "nothing deprecated in use in the last 30 days" };
  const lines = items.map((i) => {
    const use = i.successor || "see the docs";
    const when = i.sunset ? `sunset ${i.sunset}, ${i.daysLeft} days left` : "no sunset set";
    return `${i.key} (${i.count} calls; use ${use}; ${when})`;
  });
  for (const s of old) lines.push(`${s.sdk} ${s.version} is below the minimum supported version`);
  const urgent = items.some((i) => i.sunset && i.daysLeft < FAIL_WITHIN_DAYS);
  return {
    check,
    status: urgent ? "fail" : "warn",
    detail: `${lines.join("; ")}. https://bivrotha.com/docs/deprecation-policy`,
  };
}

/** `deprecations [--days N]`: what the org still uses that is deprecated. */
export const command: Command = {
  names: ["deprecations"],
  summary: "deprecated things your org still uses [--days N]",
  help: { deprecations: USAGE },
  run: async (e) => {
    const days = daysOf(e.args);
    return client(e.ctx(), e.fetch).mgmt("GET", "deprecations", {
      query: days === undefined ? {} : { days },
    });
  },
};
