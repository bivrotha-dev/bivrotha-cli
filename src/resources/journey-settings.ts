import { type Args, need, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1402;

const HOLDOUT_USAGE =
  "bivrotha journey-settings holdout-stats --goal <event> [--goal <event> ...] [--from t] [--to t] [--window-secs n] [--category c]";
const MAX_GOALS = 5;

/** The goals of the call: every `--goal`, up to five. */
const goals = (a: Args): string[] => {
  const g = [...new Set(a.all.get("--goal") ?? [])];
  if (!g.length || g.length > MAX_GOALS) throw usage(HOLDOUT_USAGE);
  return g;
};

/**
 * holdout-stats --goal <event> ...: the org-wide holdout against the people messaged, one answer
 * per goal (the route takes the goals one call at a time from the CLI, so the answers are merged).
 */
const holdoutStats = async (c: Client, a: Args) => {
  const query = {
    from: str(a, "--from"),
    to: str(a, "--to"),
    windowSecs: str(a, "--window-secs"),
    category: str(a, "--category"),
  };
  let merged: Record<string, unknown> | undefined;
  for (const goal of goals(a)) {
    const one = (await c.mgmt("GET", "journeys/holdout/stats", {
      query: { ...query, goal },
    })) as Record<string, unknown>;
    merged = merged
      ? { ...merged, goals: [...(merged.goals as unknown[]), ...(one.goals as unknown[])] }
      : one;
  }
  return merged;
};

/** set-holdout <pct> [--category a,b]: holds that share of the people out of every journey. */
const SET_USAGE = "bivrotha journey-settings set-holdout <pct 1-50> [--category a,b] | off";
const setHoldout = (c: Client, a: Args) => {
  const v = need(a, 2, SET_USAGE);
  const orgId = c.ctx.org;
  if (!orgId) throw usage("set-holdout needs --org <org id> (or a configured org)");
  if (v === "off")
    return c.mgmt("PUT", "journeys/settings", { body: { orgId, globalHoldout: null } });
  if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 50) throw usage(SET_USAGE);
  const cats = str(a, "--category");
  return c.mgmt("PUT", "journeys/settings", {
    body: {
      orgId,
      globalHoldout: {
        pct: Number(v),
        ...(cats ? { categories: cats.split(",").filter(Boolean) } : {}),
      },
    },
  });
};

export const resource: Resource = {
  name: "journey-settings",
  aliases: ["journey-setting"],
  path: "journeys/settings",
  verbs: ["list", "get", "create", "update"],
  key: "orgId",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  custom: { "holdout-stats": holdoutStats, "set-holdout": setHoldout },
  why: { delete: "remove one setting by sending it as null with `update`" },
  note:
    "list/get show the org's journey settings (frequency cap, quiet hours, channel defaults, test " +
    "subjects and the org-wide holdout); update --data '{...}' changes the fields it names and keeps " +
    "the rest; set-holdout <pct 1-50> [--category a,b] holds that share of the people out of every " +
    "journey's sends and set-holdout off removes it; " +
    "update --data '{\"holdoutExempt\":[\"account:staff-1\"]}' lists the subjects no holdout applies to and " +
    "update --data '{\"rotateHoldout\":true}' draws a new group; " +
    "holdout-stats --goal <event> [--goal ...] [--from t] [--to t] [--window-secs n] [--category c] " +
    "reads the held-out group against the people messaged (lift, interval, p-value)",
};
