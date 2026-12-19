import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 480;

export const resource: Resource = {
  name: "reports",
  aliases: ["report"],
  path: "analytics/reports",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actionBody: ["share"],
  actions: { run: ["GET", "run"], share: ["POST", "share"], unshare: ["DELETE", "share"] },
  actionFlags: { run: { "--format": "format" } },
  note:
    "saved analytics reports. run <id> [--format csv] runs one now and delivers nothing; " +
    "share <id> [--data '{\"expiresInDays\":7,\"passcode\":\"...\"}'] makes a read-only link " +
    "that expires (90 days by default; the token is shown once; needs data.export); " +
    "unshare <id> revokes it; `shares list` shows every link of the org",
};
