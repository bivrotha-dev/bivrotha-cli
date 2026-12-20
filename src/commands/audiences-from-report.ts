import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const FROM_REPORT_HELP = `bivrotha audiences from-report <name> --kind funnel|retention|ltv|breakdown|paths|attribution --params '<json>' --cell '<json>' [--purpose analytics] [--usage export] [--k-min 50] [--live]
bivrotha audiences from-report <name> --kind query --query '<json>' --cell '<json>'
  Saves the people in one cell of a report as an audience (POST /audiences/from-report). --params is the
  report's query string as a JSON object of strings (as a saved report stores it), --query the POST
  /analytics/query body, --cell the cell: funnel {"reached":2}, retention {"day":"2026-11-01","offset":1,"retained":false},
  ltv {"day":"..."}, breakdown {"group":{"country":"DE"}}, paths {"path":["a","b"]}, attribution {"channel":"email","campaign":""}.
  A snapshot lists the people who granted the purpose now (422 below_k_min under --k-min, at least 50);
  --live (funnel only) saves the step as a rule that stays current.`;

const KINDS = ["funnel", "retention", "ltv", "breakdown", "paths", "attribution", "query"];

function json(e: Env, flag: string): unknown {
  const v = str(e.args, flag);
  if (v === undefined) return undefined;
  try {
    return JSON.parse(v);
  } catch {
    throw new CliError(`${flag} needs a JSON object`, EXIT.USAGE);
  }
}

/** `bivrotha audiences from-report <name>`: POST /audiences/from-report. */
export async function fromReport(e: Env): Promise<unknown> {
  const name = need(e.args, 2, FROM_REPORT_HELP);
  const kind = str(e.args, "--kind");
  if (kind === undefined || !KINDS.includes(kind)) throw usage(FROM_REPORT_HELP);
  const cell = json(e, "--cell");
  if (cell === undefined) throw usage(FROM_REPORT_HELP);
  const params = json(e, "--params");
  const query = json(e, "--query");
  if (kind === "query" ? query === undefined : params === undefined) throw usage(FROM_REPORT_HELP);
  const kMin = str(e.args, "--k-min");
  if (kMin !== undefined && !/^\d+$/.test(kMin))
    throw usage("--k-min is a whole number, 50 or more");
  return client(e.ctx(), e.fetch).mgmt("POST", "audiences/from-report", {
    body: {
      name,
      kind,
      cell,
      ...(params === undefined ? {} : { params }),
      ...(query === undefined ? {} : { query }),
      ...(str(e.args, "--purpose") ? { purpose: str(e.args, "--purpose") } : {}),
      ...(str(e.args, "--usage") ? { usage: str(e.args, "--usage") } : {}),
      ...(kMin === undefined ? {} : { kMin: Number(kMin) }),
      ...(e.args.flags.has("--live") ? { mode: "live" } : {}),
    },
  });
}

export const command: Command = {
  names: ["audiences", "audience"],
  // other `audiences` words go to the management resource of that name
  when: (a) => a.pos[1] === "from-report",
  run: fromReport,
  summary: "audiences from-report: save the people in one cell of a report as an audience",
  help: { audiences: FROM_REPORT_HELP },
  complete: { audiences: ["from-report"] },
};
