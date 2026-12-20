import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha links create <touchType> <touchId> [--url <destination>] [--ref <ref>] [--expires <ISO time>] [--property <id>]
  [--data '{"campaign":"december","meta":{"server":"srv_1"}}' | --file f.json]
bivrotha links list [<touchType> [<touchId>]] [--archived] [--limit 1..1000] [--cursor <nextCursor>]
bivrotha links get <ref>
bivrotha links update <ref> [--expires <ISO time>|never] [--data '{"campaign":"x","meta":{...}}']
bivrotha links archive <ref>
  Campaign links (MK-57): a ref that names a declared touch type and an id. Any event whose page URL carries
  ?bv_ref=<ref>, from a browser or a server, records that touch. With --url the answer's \`url\` is the
  destination with bv_ref added. A ref names a campaign, a partner or a placement, never a person.
  archive stops a link recording touches; its ref is never reused. Needs property.manage to change.`;

/** `links create|list|get|update|archive`. */
export const command: Command = {
  names: ["links"],
  summary: "`links create|list|get|update|archive`: campaign links whose ref records a touch",
  help: { links: USE },
  complete: { links: ["create", "list", "get", "update", "archive"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[1];
    const c = client(e.ctx(), e.fetch);
    const file = str(a, "--data") || str(a, "--file") ? readBody(a) : {};
    if (op === "list")
      return c.mgmt("GET", "links", {
        query: {
          touchType: a.pos[2],
          touchId: a.pos[3],
          archived: has(a, "--archived") ? "true" : undefined,
          limit: str(a, "--limit"),
          cursor: str(a, "--cursor"),
        },
      });
    if (op === "get") return c.mgmt("GET", `links/${encodeURIComponent(need(a, 2, USE))}`);
    if (op === "archive") return c.mgmt("DELETE", `links/${encodeURIComponent(need(a, 2, USE))}`);
    if (op === "update") {
      const ref = need(a, 2, USE);
      const expires = str(a, "--expires");
      const body = {
        ...file,
        ...(expires === undefined ? {} : { expiresAt: expires === "never" ? null : expires }),
      };
      if (Object.keys(body).length === 0) throw usage(USE);
      return c.mgmt("PATCH", `links/${encodeURIComponent(ref)}`, { body });
    }
    if (op !== "create") throw usage(USE);
    const body = {
      ...file,
      touchType: need(a, 2, USE),
      touchId: need(a, 3, USE),
      ...(str(a, "--url") ? { destinationUrl: str(a, "--url") } : {}),
      ...(str(a, "--ref") ? { ref: str(a, "--ref") } : {}),
      ...(str(a, "--expires") ? { expiresAt: str(a, "--expires") } : {}),
      ...(str(a, "--property") ? { propertyId: str(a, "--property") } : {}),
    };
    return c.mgmt("POST", "links", { body });
  },
};
