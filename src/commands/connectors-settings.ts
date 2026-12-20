import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha connectors update <connector> <sourceKey> [--inbound <file.json>] [--unmapped drop|keep] [--trust-person-id true|false] [--consent-basis stored|source_attested] [--reads panel|none]
  Changes a signed-envelope source's settings (IN-42, IN-44): --inbound merges rules by '<object>.<verb>' (a null
  value removes one), --unmapped says what happens to a type no rule takes, --trust-person-id decides whether
  person.id is the shared person key and the account id (changing it splits or joins profiles from the next event
  and never rewrites history), --consent-basis source_attested keeps the sender's purposes when nothing is stored,
  --reads panel lets a support chat source read a person's panel with its own secret (IN-77); --reads none turns it off.`;

const bool = (v: string | undefined, flag: string): boolean | undefined => {
  if (v === undefined) return undefined;
  if (v !== "true" && v !== "false") throw usage(`${flag} wants true or false`);
  return v === "true";
};

async function update(e: Env): Promise<unknown> {
  const a = e.args;
  const connector = need(a, 2, HELP);
  const sourceKey = need(a, 3, HELP);
  const body: Record<string, unknown> = {};
  const inbound = str(a, "--inbound");
  if (inbound) {
    try {
      body.inbound = JSON.parse(readFileSync(inbound, "utf8"));
    } catch (err) {
      throw new CliError(
        `cannot read ${inbound}: ${err instanceof Error ? err.message : err}`,
        EXIT.USAGE,
      );
    }
  }
  const unmapped = str(a, "--unmapped");
  if (unmapped) body.unmapped = unmapped;
  const trust = bool(str(a, "--trust-person-id"), "--trust-person-id");
  if (trust !== undefined) body.trustPersonId = trust;
  const basis = str(a, "--consent-basis");
  if (basis) body.consentBasis = basis;
  const reads = str(a, "--reads");
  if (reads) {
    if (reads !== "panel" && reads !== "none") throw usage("--reads wants panel or none");
    body.reads = reads === "panel" ? ["panel"] : [];
  }
  if (!Object.keys(body).length) throw usage(HELP);
  return client(e.ctx(), e.fetch).mgmt(
    "PATCH",
    `connectors/${encodeURIComponent(connector)}/${encodeURIComponent(sourceKey)}`,
    { body },
  );
}

export const command: Command = {
  names: ["connectors", "connector"],
  when: (a) =>
    a.pos[1] === "update" &&
    (has(a, "--inbound") ||
      has(a, "--unmapped") ||
      has(a, "--trust-person-id") ||
      has(a, "--consent-basis") ||
      has(a, "--reads")),
  run: update,
  summary:
    "connectors update <connector> <sourceKey> --inbound|--unmapped|--trust-person-id|--consent-basis|--reads",
  help: { connectors: HELP },
  complete: { connectors: ["update"] },
};
