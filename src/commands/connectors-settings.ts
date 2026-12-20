import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha connectors update <connector> <sourceKey> [--inbound <file.json>] [--unmapped drop|keep] [--trust-person-id true|false] [--consent-basis stored|source_attested]
  Changes a signed-envelope source's settings (IN-42, IN-44): --inbound merges rules by '<object>.<verb>' (a null
  value removes one), --unmapped says what happens to a type no rule takes, --trust-person-id decides whether
  person.id is the shared person key and the account id (changing it splits or joins profiles from the next event
  and never rewrites history), --consent-basis source_attested keeps the sender's purposes when nothing is stored.`;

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
      has(a, "--consent-basis")),
  run: update,
  summary:
    "connectors update <connector> <sourceKey> --inbound|--unmapped|--trust-person-id|--consent-basis",
  help: { connectors: HELP },
  complete: { connectors: ["update"] },
};
