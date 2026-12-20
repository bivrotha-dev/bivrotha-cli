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
  actionBody: ["share"],
  actions: { share: ["POST", "share"], unshare: ["DELETE", "share"] },
  note:
    'create --data \'{"name":"Growth","reportIds":["<reportId>"]}\' groups saved reports; ' +
    "share <id> [--data '{\"expiresInDays\":7,\"passcode\":\"...\"}'] makes a read-only link " +
    "that expires (90 days by default; the token is shown once; needs data.export); " +
    "unshare <id> revokes it; `shares list` shows every link of the org",
};
