import { type Args, usage } from "../args.ts";
import type { Client } from "../http.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 431;

const idPath = (s: string) => encodeURIComponent(s);

/** `<verb> <teamId> <childId>`: DELETE /teams/{id}/<child>/{childId}. */
const drop = (child: "members" | "grants", use: string) => (c: Client, a: Args) => {
  const id = a.pos[2];
  const childId = a.pos[3];
  if (!id || !childId) throw usage(use);
  return c.mgmt("DELETE", `teams/${idPath(id)}/${child}/${idPath(childId)}`);
};

export const resource: Resource = {
  name: "teams",
  aliases: ["team"],
  path: "teams",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  flagQuery: { "--reassign-to": "reassignTo" },
  actions: {
    members: ["GET", "members"],
    grants: ["GET", "grants"],
    "add-member": ["POST", "members"],
    "add-grant": ["POST", "grants"],
  },
  actionBody: ["add-member", "add-grant"],
  actionFlags: {
    "add-member": { "--user": "userId" },
    "add-grant": {
      "--role": "role",
      "--property-id": "propertyId",
      "--environment": "environment",
    },
  },
  custom: {
    "remove-member": drop("members", "bivrotha teams remove-member <teamId> <userId>"),
    "remove-grant": drop("grants", "bivrotha teams remove-grant <teamId> <grantId>"),
  },
  note:
    "create --data '{\"name\":\"growth\"}'; add-member <id> --user <userId>; " +
    "add-grant <id> --role developer [--environment dev] [--property-id <id>]; members <id> and " +
    "grants <id> list them; remove-member <id> <userId>, remove-grant <id> <grantId>; " +
    "delete <id> [--reassign-to <team>] removes the team (409 team_in_use while a " +
    "resource names it as owner-team unless --reassign-to hands those to another team). The people of a team made by the identity provider are read-only.",
};
