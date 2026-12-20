import { need, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1248;

const decide =
  (action: "accept" | "dismiss"): NonNullable<Resource["custom"]>[string] =>
  async (c, a) => {
    const id = need(a, 2, `bivrotha group proposals ${action} <id>`);
    const groupId = str(a, "--group-id");
    if (groupId !== undefined && action === "dismiss") throw usage("--group-id goes with accept");
    return c.mgmt("POST", `profiles/groups/proposals/${encodeURIComponent(id)}`, {
      body: { orgId: c.ctx.org, action, ...(groupId ? { groupId } : {}) },
    });
  };

export const resource: Resource = {
  name: "group-proposals",
  path: "profiles/groups/proposals",
  verbs: ["list"],
  key: "path",
  flagQuery: { "--kind": "kind", "--status": "status" },
  custom: { accept: decide("accept"), dismiss: decide("dismiss") },
  why: {
    get: "list shows each proposal with its members",
    create: "proposals are made by the hourly pass, not by hand",
    update: "accept or dismiss a proposal",
    delete: "dismiss a proposal to keep it from coming back",
  },
  note:
    "people who share a postal address or a payment fingerprint, proposed as a group (EV-90; off " +
    "until groupProposals.household.enabled). list [--kind household] [--status " +
    "proposed|accepted|dismissed|all]; accept <id> [--group-id g] makes the group; dismiss <id> " +
    "keeps it from being proposed again. Also written `bivrotha group proposals list|accept|dismiss`",
};
