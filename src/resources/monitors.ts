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
    "monitors: event volume (drop to zero, or a spike) or, with metric rec_fallback_share, rec_ctr_drop, " +
    "catalog_stale or rec_fold_late and params, recommendation quality. update <id> --data '{\"paused\":true}' " +
    "pauses one; alerts <id> lists the alerts it fired, newest first",
};
