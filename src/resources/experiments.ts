import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 170;

export const resource: Resource = {
  name: "experiments",
  aliases: ["experiment"],
  path: "experiments",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  property: true,
  actions: {
    start: ["POST", "start"],
    stop: ["POST", "stop"],
    results: ["GET", "results"],
  },
  actionBody: ["stop"],
  actionFlags: { stop: { "--ship": "ship" } },
  note:
    'create --data \'{"propertyId":..,"flagKey":..,"name":..,"primaryMetric":..}\'; ' +
    "design fields change only while draft",
};
