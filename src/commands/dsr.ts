import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const KINDS = ["access", "delete", "opt_out"];
const METHODS = [
  "session",
  "password",
  "email_code",
  "sms_code",
  "sso",
  "document",
  "support_agent",
  "other",
];

export const DSR_HELP = `bivrotha dsr create --subject <ref> [--kind access|delete|opt_out] [--property <id>]
  [--jurisdiction gdpr|ccpa|...] [--verified-method ${METHODS.join("|")}]
  [--verified-by <who>] [--verified-at <ISO time>]
      File a data-subject request (default kind: delete). <ref> is any subject reference:
      an id as sent on events, account:42, anon:..., email:a@b.co, hashed_email:<sha256>,
      phone:+15551234567, hashed_phone:<sha256>, a profile id or ext:<namespace>:<id>.
      One case is filed with one request per property the person is known on. You have
      verified the person: nobody is contacted. --verified-by defaults to "cli",
      --verified-at to now.
bivrotha dsr ls [--status received|in_progress|completed|rejected] [--overdue] [--case <caseId>]
  [--cases] [--limit n] [--cursor c]      requests, newest first; --cases lists one row per case
bivrotha dsr get <requestId | caseId>     status, deadline, signed evidence, the export (access)`;

// shortcut: the shared parser (args.ts VALUED) does not know these flags yet, so `--kind delete`
// reaches us as a switch plus a positional. Their values are read back from the positionals in
// flag order; `--kind=delete` already parses. Inert once the flags are added to VALUED.
const OWN = [
  "--kind",
  "--jurisdiction",
  "--verified-method",
  "--verified-by",
  "--verified-at",
  "--case",
];

/** Values of this command's flags, however they were written. `rest` is what remains positional. */
export function dsrFlags(a: Args, from: number): { v: Map<string, string>; rest: string[] } {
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

const oneOf = (flag: string, v: string, allowed: readonly string[]): string => {
  if (!allowed.includes(v)) throw usage(`${flag} ${allowed.join("|")}`);
  return v;
};

/** POST /dsr body from the flags. */
export function createBody(a: Args, org: string | undefined, now = new Date()) {
  const { v, rest } = dsrFlags(a, 2);
  if (rest.length) throw usage(`unexpected argument: ${rest[0]}\n${DSR_HELP}`);
  const subject = str(a, "--subject");
  if (!subject) throw usage("bivrotha dsr create --subject <ref> [--kind delete]");
  if (!org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
  const method = v.get("--verified-method");
  const by = v.get("--verified-by");
  const at = v.get("--verified-at");
  if (!method && (by || at)) throw usage("--verified-by and --verified-at need --verified-method");
  if (at && Number.isNaN(Date.parse(at))) throw usage("--verified-at must be an ISO time");
  const property = str(a, "--property");
  const jurisdiction = v.get("--jurisdiction");
  return {
    orgId: org,
    kind: oneOf("--kind", v.get("--kind") ?? "delete", KINDS),
    subject,
    ...(property ? { propertyId: property } : {}),
    ...(jurisdiction ? { jurisdiction } : {}),
    ...(method
      ? {
          verified: {
            method: oneOf("--verified-method", method, METHODS),
            at: at ? new Date(at).toISOString() : now.toISOString(),
            by: by ?? "cli",
          },
        }
      : {}),
  };
}

export async function dsr(e: Env): Promise<unknown> {
  const a = e.args;
  const c = () => client(e.ctx(), e.fetch);
  const sub = need(a, 1, "bivrotha dsr create|ls|get");
  if (sub === "create" || sub === "new")
    return c().mgmt("POST", "dsr", { body: createBody(a, e.ctx().org) });
  if (sub === "ls" || sub === "list") {
    const { v } = dsrFlags(a, 2);
    const query: Record<string, string> = {};
    for (const [flag, name] of [
      ["--status", "status"],
      ["--limit", "limit"],
      ["--cursor", "cursor"],
    ] as const) {
      const s = str(a, flag);
      if (s) query[name] = s;
    }
    const caseId = v.get("--case");
    if (caseId) query.caseId = caseId;
    if (has(a, "--overdue")) query.overdue = "true";
    if (has(a, "--cases")) query.group = "case";
    return c().mgmt("GET", "dsr", { query });
  }
  if (sub === "get" || sub === "show") {
    const id = need(a, 2, "bivrotha dsr get <requestId | caseId>");
    return c().mgmt("GET", `dsr/${encodeURIComponent(id)}`);
  }
  throw usage("bivrotha dsr create|ls|get");
}

export const command: Command = {
  names: ["dsr"],
  run: dsr,
  summary:
    "dsr create|ls|get                 data-subject requests from any identifier (account:, email:, phone:, ...)",
  help: { dsr: DSR_HELP },
  complete: { dsr: ["create", "ls", "get"] },
};
