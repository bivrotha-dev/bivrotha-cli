import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SETTINGS_HELP = `bivrotha analytics settings get
bivrotha analytics settings set [--min-cohort 10] [--tz Europe/Berlin] [--week-start monday|sunday]
  get: the org's analytics settings: the fewest people a group-scoped answer may be about
  (groupMinCohort, 2 to 1000, default 10), the IANA time zone days, weeks and months are cut in
  when a request names none (tz, default UTC) and the first day of the week (weekStart).
  set: changes the ones named, the rest keep their value (needs org.manage). Config-as-code:
  the \`analyticsSettings\` key of the config file.`;

const WEEK = ["monday", "sunday"];

/** The PUT /analytics/settings body of the `set` flags; usage errors name the flag. */
export function settingsBody(a: Env["args"]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const cohort = str(a, "--min-cohort");
  if (cohort !== undefined) {
    const n = Number(cohort);
    if (!Number.isInteger(n) || n < 2 || n > 1000) throw usage("--min-cohort is 2 to 1000");
    body.groupMinCohort = n;
  }
  const tz = str(a, "--tz");
  if (tz !== undefined) body.tz = tz;
  const week = str(a, "--week-start");
  if (week !== undefined) {
    if (!WEEK.includes(week)) throw usage("--week-start is monday or sunday");
    body.weekStart = week;
  }
  if (!Object.keys(body).length) throw usage(SETTINGS_HELP);
  return body;
}

/** `bivrotha analytics settings get|set` on GET/PUT /analytics/settings (AJ-89, AJ-90, MK-10). */
export async function analyticsSettings(e: Env): Promise<unknown> {
  const sub = need(e.args, 2, SETTINGS_HELP);
  const c = client(e.ctx(), e.fetch);
  if (sub === "get") return c.mgmt("GET", "analytics/settings");
  if (sub !== "set") throw usage(SETTINGS_HELP);
  return c.mgmt("PUT", "analytics/settings", {
    body: { ...settingsBody(e.args), orgId: c.ctx.org },
  });
}

export const command: Command = {
  names: ["analytics"],
  // other `analytics` words go to the management resource of that name
  when: (a) => a.pos[1] === "settings",
  run: analyticsSettings,
  summary: "analytics settings: the smallest group cohort, the time zone and the week start",
  help: { analytics: SETTINGS_HELP },
  complete: { analytics: ["settings"] },
};
