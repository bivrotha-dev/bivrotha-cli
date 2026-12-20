import { type Args, CliError, EXIT, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 120;

const USAGE =
  "bivrotha connectors create --data '{...}' [--preset <id>] [--subject-metadata-key=<key>]";

/**
 * create: --data/--file is the body. `--preset <id>` (MK-77) fills `mapping` from the preset of
 * GET /integrations (the keys of the body's own mapping win) and marks the source with `preset`, so it
 * needs no plan feature for a hand-made mapping; it works for every webhook preset and
 * sets `connector` to generic. `--subject-metadata-key=<key>` (MK-112) writes the mapping key
 * subject_metadata_key: where in a billing provider's object your own account id is kept.
 */
async function create(c: Client, a: Args) {
  const body: Record<string, unknown> = {
    ...(c.ctx.org ? { orgId: c.ctx.org } : {}),
    ...readBody(a),
  };
  const preset = str(a, "--preset");
  const key = str(a, "--subject-metadata-key");
  if (preset || key) {
    const own = body.mapping;
    if (own !== undefined && (typeof own !== "object" || own === null || Array.isArray(own)))
      throw usage(`${USAGE} (mapping is a JSON object)`);
    let mapping: Record<string, unknown> = {};
    if (preset) {
      if (body.connector !== undefined && body.connector !== "generic")
        throw usage(`${USAGE} (a preset is a generic webhook source)`);
      const j = (await c.mgmt("GET", "integrations")) as unknown;
      const rows = (Array.isArray(j) ? j : ((j as { items?: unknown[] })?.items ?? [])) as {
        id?: string;
        mapping?: Record<string, unknown>;
      }[];
      const hit = rows.find((r) => r.id === preset && r.mapping && Object.keys(r.mapping).length);
      if (!hit?.mapping)
        throw new CliError(
          `"${preset}" is not a webhook preset; GET /integrations lists them`,
          EXIT.NOT_FOUND,
        );
      mapping = { ...hit.mapping, preset };
      body.connector = "generic";
    }
    if (key) mapping.subject_metadata_key = key;
    body.mapping = { ...mapping, ...(own as Record<string, unknown> | undefined) };
  }
  return c.mgmt("POST", "connectors", { body });
}

export const resource: Resource = {
  name: "connectors",
  aliases: ["connector"],
  path: "connectors",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PATCH",
  custom: { create },
  note:
    "address one connection as <connector>/<sourceKey>; update changes purposes/mapping, " +
    "create it again to rotate secrets; create takes --preset <id> (a webhook preset of " +
    "`integrations list`) and --subject-metadata-key=<key>",
};
