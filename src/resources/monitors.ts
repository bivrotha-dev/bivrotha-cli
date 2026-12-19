import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 470;

export const resource: Resource = {
  name: "monitors",
  aliases: ["monitor"],
  path: "analytics/monitors",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: { alerts: ["GET", "alerts"] },
  note:
    "event volume monitors (drop to zero, or a spike). update <id> --data '{\"paused\":true}' pauses one; " +
    "alerts <id> lists the alerts it fired, newest first",
};
