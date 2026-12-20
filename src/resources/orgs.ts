import { has, need, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 10;

export const resource: Resource = {
  name: "orgs",
  aliases: ["org"],
  path: "orgs",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  actions: { restore: ["POST", "restore"] },
  custom: {
    // OP-22: dry run (--to <region>), ask (--to <region> --ask) or status (no --to)
    "region-migration": (c, a) => {
      const U = "bivrotha orgs region-migration <id> [--to <region> [--ask [--window <iso time>]]]";
      const id = need(a, 2, U);
      const path = `orgs/${encodeURIComponent(id)}/region-migration`;
      const to = str(a, "--to");
      if (!to) return c.mgmt("GET", path);
      if (!has(a, "--ask")) return c.mgmt("GET", path, { query: { to } });
      const from = str(a, "--window");
      if (has(a, "--window") && !from) throw usage(U);
      return c.mgmt("POST", path, { body: { to, ...(from ? { window: { from } } : {}) } });
    },
  },
  note:
    "delete keeps an org with no live properties for 30 days and restore <id> brings it back " +
    "(409 org_not_empty while a property is not deleted, 409 restore_window_passed afterwards); " +
    "region-migration <id> --to eu shows what moving the org to that region would move, add --ask to ask",
};
