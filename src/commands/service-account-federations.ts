import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USAGE =
  "bivrotha service-accounts federations list <accountId> | create <accountId> --issuer <url> " +
  "--audience <aud> --subject-pattern <glob> [--claim k=v]... [--max-ttl-seconds 900] | " +
  "delete <accountId> <federationId>";

/** `--claim k=v` pairs (repeatable) as the claimConditions of the API. */
export function claimsOf(pairs: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of pairs) {
    const i = kv.indexOf("=");
    if (i < 1) throw usage(`--claim ${kv}: expected name=value`);
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

/** The request body of `federations create`. */
export function createBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const issuer = str(a, "--issuer");
  const audience = str(a, "--audience");
  const subjectPattern = str(a, "--subject-pattern");
  if (!issuer || !audience || !subjectPattern) throw usage(USAGE);
  const ttl = str(a, "--max-ttl-seconds");
  const n = ttl === undefined ? undefined : Number(ttl);
  if (n !== undefined && !Number.isInteger(n)) throw usage("--max-ttl-seconds is a whole number");
  return {
    issuer,
    audience,
    subjectPattern,
    claimConditions: claimsOf(a.all.get("--claim") ?? []),
    ...(n === undefined ? {} : { maxTtlSeconds: n }),
  };
}

/** `service-accounts federations list|create|delete`: the issuers a service account trusts (DX-64). */
async function run(e: Env): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2];
  const account = need(a, 3, USAGE);
  const base = `service-accounts/${encodeURIComponent(account)}/federations`;
  const c = client(e.ctx(), e.fetch);
  if (verb === "list") return c.mgmt("GET", base);
  if (verb === "create") return c.mgmt("POST", base, { body: createBody(e) });
  if (verb === "delete") {
    const id = need(a, 4, USAGE);
    await c.mgmt("DELETE", `${base}/${encodeURIComponent(id)}`);
    e.io.err(`${id} deleted: tokens already issued live out their lifetime\n`);
    return EXIT.OK;
  }
  throw new CliError(`unknown federations command "${verb ?? ""}"\n${USAGE}`, EXIT.USAGE);
}

export const command: Command = {
  names: ["service-accounts", "service-account"],
  // everything else is the generic resource (list, get, create, delete, token)
  when: (a) => a.pos[1] === "federations" || a.pos[1] === "federation",
  help: {
    "service-accounts": `${USAGE}
  The OpenID issuers a service account trusts, so a pipeline signs in with its own identity token
  (\`bivrotha login --oidc\`) and holds no stored secret. --subject-pattern is a glob over the token's
  sub (* any run, ? one character); --claim name=value (repeatable) must equal a claim of the token;
  tokens live at most --max-ttl-seconds (60 to 3600, default 900).`,
  },
  run,
};
