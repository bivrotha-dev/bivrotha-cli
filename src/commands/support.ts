import { type Args, CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";
import type { Env } from "./env.ts";

const SEVERITIES = ["S1", "S2", "S3", "S4"] as const;

const USAGE = `bivrotha support
  How to reach support, its hours and the first-response target of each plan and severity
  (GET /api/v1/support; public). With a login and an org it adds your plan, your targets and, on
  Enterprise, the named contact and shared channel.
bivrotha support report --severity S1|S2|S3|S4 --subject <text> [--description <text>]
  [--request-id <id>[,<id>...]] [--contact <email>]
  Reports a problem (POST /api/v1/support/tickets). The ticket carries your org, plan and the log
  rows of the request ids. Without --request-id the newest failing request of the org is sent.
  S1 = production down, S2 = major feature broken, S3 = degraded with a workaround, S4 = question.
bivrotha support list [--limit n]     your org's tickets, newest first
bivrotha support get <SUP-n>          one ticket`;

// shortcut: the shared parser (args.ts VALUED) does not know these flags yet, so `--severity S2`
// reaches us as a switch plus a positional. Their values are read back from the positionals in flag
// order; `--severity=S2` already parses. Inert once the flags are added to VALUED.
const OWN = ["--severity", "--description", "--request-id", "--contact"];

/** Values of this command's flags, however they were written. `rest` is what remains positional. */
export function supportFlags(a: Args, from: number): { v: Map<string, string>; rest: string[] } {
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

/** The body of POST /support/tickets from the flags (the request ids are added by the caller). */
export function reportBody(a: Args): {
  subject: string;
  description: string;
  severity: (typeof SEVERITIES)[number];
  requestIds: string[];
  contactEmail?: string;
} {
  const { v, rest } = supportFlags(a, 2);
  if (rest.length) throw usage(`unexpected argument: ${rest[0]}\n${USAGE}`);
  const subject = str(a, "--subject");
  const severity = v.get("--severity");
  if (!subject || !severity)
    throw usage("bivrotha support report --severity S1|S2|S3|S4 --subject <text>");
  if (!(SEVERITIES as readonly string[]).includes(severity))
    throw usage("--severity is one of S1, S2, S3, S4");
  const contact = v.get("--contact");
  return {
    subject,
    description: v.get("--description") ?? `${subject}\n\nReported with the bivrotha CLI.`,
    severity: severity as (typeof SEVERITIES)[number],
    requestIds: (v.get("--request-id") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    ...(contact ? { contactEmail: contact } : {}),
  };
}

/** The public support table; sends the credential and org when there are some, for the org's own terms. */
async function info(e: Env): Promise<unknown> {
  const ctx = e.ctx();
  const own = ctx.token && ctx.org;
  const query = own ? `?orgId=${encodeURIComponent(ctx.org ?? "")}` : "";
  const url = `${ctx.apiUrl}/api/v1/support${query}`;
  let res: Awaited<ReturnType<typeof e.fetch>>;
  try {
    res = await e.fetch(url, {
      headers: {
        "user-agent": "bivrotha-cli",
        ...(own ? { authorization: `Bearer ${ctx.token}` } : {}),
      },
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
  }
  const text = await res.text();
  if (!res.ok)
    throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
  return JSON.parse(text) as unknown;
}

/** `support [report|list|get]`: how to reach support, and tickets with the request context attached. */
export const command: Command = {
  names: ["support"],
  summary: "how to reach support and its targets; report a problem (support report)",
  help: { support: USAGE },
  complete: { support: ["report", "list", "get"] },
  async run(e) {
    const sub = e.args.pos[1];
    if (sub === undefined) return info(e);
    const c = client(e.ctx(), e.fetch);
    if (sub === "list") {
      const limit = str(e.args, "--limit");
      return c.mgmt("GET", "support/tickets", { query: limit ? { limit } : {} });
    }
    if (sub === "get") {
      const id = e.args.pos[2];
      if (!id) throw usage("bivrotha support get <SUP-n>");
      return c.mgmt("GET", `support/tickets/${encodeURIComponent(id)}`);
    }
    if (sub !== "report") throw usage(`unknown support command "${sub}"\n${USAGE}`);
    const body = reportBody(e.args);
    if (!body.requestIds.length) {
      // the newest failing request of the org: what the user most likely means by "the error I just saw"
      const r = (await c
        .mgmt("GET", "requests", { query: { status: "error", limit: 1 } })
        .catch(() => null)) as { requests?: { requestId?: string }[] } | null;
      const last = r?.requests?.[0]?.requestId;
      if (last) body.requestIds.push(last);
    }
    return c.mgmt("POST", "support/tickets", { body });
  },
};
