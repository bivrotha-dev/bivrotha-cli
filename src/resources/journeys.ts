import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 90;

export const resource: Resource = {
  name: "journeys",
  aliases: ["journey"],
  path: "journeys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: {
    run: ["POST", ""],
    publish: ["POST", "publish"],
    status: ["POST", "status"],
    stats: ["GET", "stats"],
  },
  actionBody: ["run", "publish", "status"],
  actionFlags: { status: { "--status": "status" } },
  note:
    'update <id> --data \'{"definition":{..}}\' publishes a version, \'{"status":"paused"}\' sets status; ' +
    "delete needs the journey paused first; " +
    "publish <id> --data '{\"definition\":{...}}' ships the next version; " +
    "status <id> --status draft|live|paused",
};
