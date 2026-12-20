import { type Args, CliError, EXIT, need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const MODES = ["auto", "notify_then_auto", "controller_approves"];
const REASONS = [
  "unverifiable",
  "duplicate",
  "manifestly_unfounded",
  "excessive",
  "legal_obligation",
  "legal_claim",
  "withdrawn_by_subject",
  "not_our_data",
  "other",
];
const OWN = [
  "--mode",
  "--after-days",
  "--due-soon-days",
  "--contact-url",
  "--reason",
  "--note",
  "--until",
];

export const RIGHTS_HELP = `bivrotha rights policy
      how requests that reach the platform directly (the public rights page, the regulator list) are
      handled for the org: mode, window, contact page, effectiveMode and role
bivrotha rights policy set --mode ${MODES.join("|")} [--after-days 1..30] [--due-soon-days 1..30]
  [--contact-url https://...]
      auto files at once; notify_then_auto files after --after-days (default 7) unless you decide
      first; controller_approves never files without your decision. An org whose properties are all
      private can only use controller_approves. Without --contact-url the contact page is cleared.
bivrotha rights approve <caseId>
bivrotha rights refuse|hold <caseId> --reason <code> [--note text] [--until <ISO time>]
      decide a case routed from such a request: approve files the request now, refuse closes the case
      and deletes nothing, hold stops the automatic filing (until --until, or a later decision).
      --reason is one of ${REASONS.join(", ")}.`;

/** The values of this command's flags, however they were written; `rest` stays positional. */
function flagsOf(a: Args, from: number): { v: Map<string, string>; rest: string[] } {
  const rest = a.pos.slice(from);
  const v = new Map<string, string>();
  for (const [k, val] of a.flags) {
    if (!OWN.includes(k)) continue;
    const s = typeof val === "string" ? val : rest.shift();
    if (s === undefined) throw usage(`${k} needs a value`);
    v.set(k, s);
  }
  return { v, rest };
}

const days = (flag: string, s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 30)
    throw usage(`${flag} is a whole number of days, 1 to 30`);
  return n;
};

export async function rights(e: Env): Promise<unknown> {
  const a = e.args;
  const c = () => client(e.ctx(), e.fetch);
  const org = e.ctx().org;
  const sub = need(a, 1, "bivrotha rights policy|approve|refuse|hold");
  if (sub === "policy") {
    const set = a.pos[2];
    if (set === undefined) return c().mgmt("GET", "consent/rights-policy");
    if (set !== "set") throw usage(RIGHTS_HELP);
    if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
    const { v, rest } = flagsOf(a, 3);
    if (rest.length) throw usage(`unexpected argument: ${rest[0]}\n${RIGHTS_HELP}`);
    const mode = v.get("--mode");
    if (!mode || !MODES.includes(mode)) throw usage(`--mode ${MODES.join("|")}`);
    const after = days("--after-days", v.get("--after-days"));
    const soon = days("--due-soon-days", v.get("--due-soon-days"));
    const url = v.get("--contact-url");
    if (url && !/^https:\/\//.test(url)) throw usage("--contact-url must be an https URL");
    return c().mgmt("PUT", "consent/rights-policy", {
      body: {
        orgId: org,
        mode,
        ...(after === undefined ? {} : { autoAfterDays: after }),
        ...(soon === undefined ? {} : { dueSoonDays: soon }),
        ...(url ? { contactUrl: url } : {}),
      },
    });
  }
  if (sub === "approve" || sub === "refuse" || sub === "hold") {
    if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
    const id = need(
      a,
      2,
      `bivrotha rights ${sub} <caseId>${sub === "approve" ? "" : " --reason <code>"}`,
    );
    const { v } = flagsOf(a, 3);
    const reason = v.get("--reason");
    if (sub !== "approve" && (!reason || !REASONS.includes(reason)))
      throw usage(`--reason ${REASONS.join("|")}`);
    const until = v.get("--until");
    if (until && (sub !== "hold" || Number.isNaN(Date.parse(until))))
      throw usage("--until is an ISO time, for hold");
    const note = v.get("--note");
    return c().mgmt("POST", `rights/${encodeURIComponent(id)}/decision`, {
      body: {
        orgId: org,
        decision: sub,
        ...(sub !== "approve" && reason ? { reasonCode: reason } : {}),
        ...(note ? { note } : {}),
        ...(until ? { holdUntil: new Date(until).toISOString() } : {}),
      },
    });
  }
  throw usage("bivrotha rights policy|approve|refuse|hold");
}

export const command: Command = {
  names: ["rights"],
  run: rights,
  summary:
    "rights policy [set]|approve|refuse|hold   how requests that reach the platform directly are handled, and the decision on one",
  help: { rights: RIGHTS_HELP },
  complete: { rights: ["policy", "approve", "refuse", "hold"] },
};
