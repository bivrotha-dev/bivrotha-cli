import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1400;

export const resource: Resource = {
  name: "property-groups",
  aliases: ["property-group", "groups-of-properties"],
  path: "property-groups",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  actions: { properties: ["GET", "properties"] },
  note:
    "a property group is a label selector over the org's properties; create takes " +
    "--data '{\"name\":\"acme\",\"selector\":\"brand=acme\",\"isolateProfiles\":true}'. isolateProfiles makes its " +
    "properties one identity space (409 group_has_profiles once a member holds events); properties <id> lists the members",
};
