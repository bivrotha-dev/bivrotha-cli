import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 390;

export const resource: Resource = {
  name: "labels",
  aliases: ["label"],
  path: "labels",
  verbs: ["list", "get", "update"],
  why: {
    create: "labels live on resources that already exist; set them with update",
    delete:
      "clear labels with update --data '{\"labels\":{}}'; delete the resource itself with its own command",
  },
  key: "path",
  getById: true,
  update: "PATCH",
  flagQuery: { selector: "selector", kind: "kind" },
  note:
    "list --selector team=growth[,!legacy] [--kind flags,journeys]; get/update <kind>/<id> " +
    '(flags: flags/<propertyId>/<key>); update --data \'{"name":…,"description":…,"labels":{…}}\'',
};
