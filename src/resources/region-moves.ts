import { type Args, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1401;

const PLAN = "bivrotha region-moves plan --to <region> [--property <id>]";
const START =
  "bivrotha region-moves start --to <region> [--property <id>] [--cut-over-at <iso time>]";

/** The body of plan and start: the context org, the target and the property (the whole org when left out). */
function body(c: Client, a: Args, use: string) {
  const to = str(a, "--to");
  if (!to) throw usage(use);
  const property = str(a, "--property");
  const at = str(a, "--cut-over-at");
  return {
    orgId: c.ctx.org,
    to,
    ...(property ? { propertyId: property } : {}),
    ...(at ? { cutOverAt: at } : {}),
  };
}

export const resource: Resource = {
  name: "region-moves",
  aliases: ["region-move"],
  path: "region-moves",
  verbs: ["list", "get"],
  key: "path",
  getById: true,
  actions: { cancel: ["POST", "cancel"] },
  custom: {
    // CS-58: the dry run: rows per store, an estimate, the blockers; nothing changes
    plan: (c, a) => c.mgmt("POST", "region-moves", { body: { ...body(c, a, PLAN), dryRun: true } }),
    // CS-58: the progress of one move (the same as get)
    status: (c, a) => {
      const id = a.pos[2];
      if (!id) throw usage("bivrotha region-moves status <id>");
      return c.mgmt("GET", `region-moves/${encodeURIComponent(id)}`);
    },
    // CS-58: start the move (the whole org without --property)
    start: (c, a) => c.mgmt("POST", "region-moves", { body: body(c, a, START) }),
  },
  why: {
    create: "start one with `region-moves start --to <region>`",
    update: "a move is stopped with `region-moves cancel <id>`",
    delete: "a move is stopped with `region-moves cancel <id>`",
  },
  note:
    "plan --to eu [--property <id>] shows what would move, how long it takes and what blocks it; start --to eu " +
    "[--property <id>] [--cut-over-at <iso>] begins (no --property: the whole org); get <id> shows progress and, " +
    "once done, the signed evidence; cancel <id> works before the cut-over",
};
