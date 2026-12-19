import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 326;

export const resource: Resource = {
  name: "store-retention",
  aliases: ["storeRetention", "retention-stores"],
  path: "retention/stores",
  verbs: ["list", "update", "delete"],
  key: "store",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  deleteAs: (id, org) => ({ body: { orgId: org, store: id, days: null } }),
  why: {
    get: "list shows every store with its setting",
    create: "the stores are a fixed list: update sets one",
  },
  note:
    "list shows every store with its default, range and your setting; " +
    'update --data \'{"store":"delivery_logs","days":14}\' sets one; ' +
    "delete <store> goes back to its default",
};
