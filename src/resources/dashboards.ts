import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 490;

export const resource: Resource = {
  name: "dashboards",
  aliases: ["dashboard"],
  path: "analytics/dashboards",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: { share: ["POST", "share"], unshare: ["DELETE", "share"] },
  note:
    'create --data \'{"name":"Growth","reportIds":["<reportId>"]}\' groups saved reports; ' +
    "share <id> makes a read-only link (the token is shown once); unshare <id> revokes it",
};
