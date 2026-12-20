import { readFileSync } from "node:fs";
import { parseYaml } from "../apply/yaml.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha integrations connect --file bundle.yaml
  Connects several integrations in one call (POST /integrations with \`connections\`): each product on its
  own property, all or nothing. The answer holds every signing secret once; keep it.
  bundle.yaml (or .json):
    connections:
      - integration: <catalog id>
        propertyId: <property uuid>
        sourceKey: <the product's org id>
        outbound:                       # optional: also deliver events to the product
          endpointUrl: https://...`;

/** The connections of a bundle file (YAML or JSON); anything else is a usage error that names the file. */
export function readBundle(path: string): unknown[] {
  let doc: unknown;
  try {
    const text = readFileSync(path, "utf8");
    doc = /\.json$/i.test(path) ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new CliError(
      `cannot read ${path}: ${err instanceof Error ? err.message : err}`,
      EXIT.USAGE,
    );
  }
  const list = Array.isArray(doc) ? doc : (doc as { connections?: unknown } | null)?.connections;
  if (!Array.isArray(list) || list.length === 0)
    throw new CliError(`${path} must hold a non-empty \`connections\` list`, EXIT.USAGE);
  return list;
}

function run(e: Env): Promise<unknown> {
  const file = str(e.args, "--file");
  if (!file || e.args.pos.length > 2) throw usage(HELP);
  const ctx = e.ctx();
  if (!ctx.org)
    throw new CliError(
      "integrations connect needs an org: pass --org or set BIVROTHA_ORG",
      EXIT.USAGE,
    );
  return client(ctx, e.fetch).mgmt("POST", "integrations", {
    body: { orgId: ctx.org, connections: readBundle(file) },
  });
}

/**
 * `integrations connect --file bundle.yaml` (IN-70). Without --file the word goes to the management
 * resource, whose `connect` creates one connection.
 */
export const command: Command = {
  names: ["integrations", "integration"],
  when: (a) => a.pos[1] === "connect" && has(a, "--file"),
  run,
  summary: "integrations connect --file bundle.yaml: connect several integrations in one call",
  help: { integrations: HELP },
  complete: { integrations: ["connect"] },
};
