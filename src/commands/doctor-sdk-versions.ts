import type { Ctx } from "../ctx.ts";
import { client, type Fetch } from "../http.ts";
import type { Check } from "./doctor.ts";

/** One row of GET /api/v1/sdk-versions (DX-56). */
export interface SdkVersionRow {
  sdk: string;
  version: string;
  events: number;
  share: number;
  status: "ok" | "update_recommended" | "below_min_supported" | "disabled";
  minSupported: string | null;
  recommended: string | null;
  kind?: "sdk" | "source";
}

const pct = (s: number) => `${(s * 100).toFixed(s > 0 && s < 0.01 ? 2 : 1)}%`;
const at = (r: SdkVersionRow) => `${r.sdk}@${r.version || "unknown"} (${pct(r.share)} of events)`;

/**
 * DX-56: the SDK versions that sent events in the last day against the version guidance in force.
 * pass when none is behind, warn naming each version below `recommended`, fail naming each below
 * `minSupported` or disabled. `skip` without a login or an org, or when the server has no route.
 */
export async function sdkVersionCheck(ctx: Ctx, f: Fetch): Promise<Check> {
  const check = "sdk versions";
  if (!ctx.token) return { check, status: "skip", detail: "needs a token" };
  if (!ctx.org) return { check, status: "skip", detail: "needs an org" };
  let rows: SdkVersionRow[];
  try {
    const r = (await client(ctx, f).mgmt("GET", "sdk-versions", {
      query: { days: 1, ...(ctx.property ? { propertyId: ctx.property } : {}) },
    })) as { versions?: SdkVersionRow[] };
    rows = Array.isArray(r?.versions) ? r.versions : [];
  } catch (e) {
    return {
      check,
      status: "skip",
      detail: `not reachable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const sdks = rows.filter((r) => r.kind !== "source");
  if (!sdks.length)
    return { check, status: "pass", detail: "no SDK sent events in the last 24 h" };
  const bad = sdks.filter((r) => r.status === "below_min_supported" || r.status === "disabled");
  const old = sdks.filter((r) => r.status === "update_recommended");
  if (!bad.length && !old.length)
    return {
      check,
      status: "pass",
      detail: `${sdks.map(at).join(", ")}; none behind the guidance`,
    };
  const lines = [
    ...bad.map((r) => {
      const why =
        r.status === "disabled" ? "disabled" : `below the minimum supported ${r.minSupported}`;
      return `${at(r)} is ${why}`;
    }),
    ...old.map((r) => `${at(r)} is below the recommended ${r.recommended}`),
  ];
  return {
    check,
    status: bad.length ? "fail" : "warn",
    detail: `${lines.join("; ")}. https://bivrotha.com/docs/sdk-stability`,
  };
}
