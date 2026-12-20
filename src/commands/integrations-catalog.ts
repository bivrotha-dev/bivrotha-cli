import { readFileSync } from "node:fs";
import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha integrations catalog list
bivrotha integrations catalog create <id> --name <name> --category <category> --inbound <file.json>
bivrotha integrations catalog delete <id>
  Your own signed-envelope catalog entries (IN-42): a product the built-in catalog does not list.
  create  --inbound is a JSON file keyed '<object>.<verb>' to {event, identify?, traits?, interests?}.
          Connect it with: bivrotha integrations connect <id> ...; its source runs on the envelope connector.
  delete  Refused (409 entry_in_use) while an enabled source speaks for the entry.`;

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new CliError(
      `cannot read ${path}: ${err instanceof Error ? err.message : err}`,
      EXIT.USAGE,
    );
  }
};

async function run(e: Env): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[2];
  const c = client(e.ctx(), e.fetch);
  if (verb === "list") return c.mgmt("GET", "integrations/catalog");
  const id = need(a, 3, HELP);
  if (verb === "delete") return c.mgmt("DELETE", `integrations/catalog/${encodeURIComponent(id)}`);
  if (verb !== "create") throw usage(HELP);
  const name = str(a, "--name");
  const category = str(a, "--category");
  const inbound = str(a, "--inbound");
  if (!name || !category || !inbound) throw usage(HELP);
  return c.mgmt("POST", "integrations/catalog", {
    body: { id, name, category, inbound: readJson(inbound) },
  });
}

export const command: Command = {
  names: ["integrations", "integration"],
  when: (a) => a.pos[1] === "catalog",
  run,
  summary: "integrations catalog list|create|delete: your own signed-envelope entries",
  help: { integrations: HELP },
  complete: { integrations: ["catalog"] },
};
