import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 322;

export const resource: Resource = {
  name: "consent-region-groups",
  aliases: ["region-groups"],
  path: "consent/region-groups",
  verbs: ["list", "update", "delete"],
  key: "path",
  update: "PUT",
  orgBody: true,
  why: {
    get: "list shows every group with its members and the policy rows that use it",
    create: "update <name> --data '{...}' creates or replaces the group",
  },
  note:
    "list shows the built-in groups (EU, EEA, UK, US_OPT_OUT_STATES) and the org's own with the rows " +
    "that use them; update <NAME> --data '{\"members\":[\"EEA\",\"UK\",\"CH\",\"CA-QC\"]}' creates or " +
    "replaces one of your groups (4 to 32 characters: A-Z, 0-9, _); delete <NAME> is refused " +
    "(409 group_in_use) while a consent region row names it",
};
