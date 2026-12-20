import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const GROUP_COMPARE_HELP = `bivrotha group compare <groupA> <groupB> --events a,b[,..10] [--from 30d --to now] [--measure count|uniques] [--k-min n]
  Two groups side by side (POST /analytics/groups/compare): the named events of each group's members, as a
  total and per member, with the ratio of A to B. A group with fewer members than --k-min (never under the
  org's smallest group cohort) is answered as suppressed. Range at most 92 days.`;

const DAY = 86_400_000;
/** A flag value as a time: an ISO date or time, `now`, or `30d` / `24h` before now. */
function instant(v: string | undefined, defDays: number): string {
  if (v === undefined) return new Date(Date.now() - defDays * DAY).toISOString();
  if (v === "now") return new Date().toISOString();
  const m = /^(\d+)([dh])$/.exec(v);
  if (m) return new Date(Date.now() - Number(m[1]) * (m[2] === "d" ? DAY : DAY / 24)).toISOString();
  if (Number.isNaN(Date.parse(v)))
    throw usage("--from and --to are an ISO time, now, or 30d / 24h ago");
  return new Date(v).toISOString();
}

/** `bivrotha group compare <a> <b>`: POST /analytics/groups/compare. */
export async function compareGroups(e: Env): Promise<unknown> {
  const a = need(e.args, 2, GROUP_COMPARE_HELP);
  const b = need(e.args, 3, GROUP_COMPARE_HELP);
  const events = (str(e.args, "--events") ?? "").split(",").filter(Boolean);
  if (events.length < 1 || events.length > 10) throw usage(GROUP_COMPARE_HELP);
  const measure = str(e.args, "--measure");
  if (measure !== undefined && !["count", "uniques"].includes(measure))
    throw usage("--measure is count or uniques");
  const kMin = str(e.args, "--k-min");
  if (kMin !== undefined && !/^\d+$/.test(kMin)) throw usage("--k-min is a whole number");
  return client(e.ctx(), e.fetch).mgmt("POST", "analytics/groups/compare", {
    body: {
      a,
      b,
      events,
      from: instant(str(e.args, "--from"), 30),
      to: instant(str(e.args, "--to"), 0),
      ...(measure === undefined ? {} : { measure }),
      ...(kMin === undefined ? {} : { kMin: Number(kMin) }),
    },
  });
}

export const command: Command = {
  names: ["group", "groups"],
  // other `group` words go to the group commands of that name
  when: (a) => a.pos[1] === "compare",
  run: compareGroups,
  summary: "group compare <a> <b>: two groups' events side by side, per member",
  help: { group: GROUP_COMPARE_HELP },
  complete: { group: ["compare"] },
};
