import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 520;

const READ_ONLY = "data health is computed from the last 30 days of traffic";

export const resource: Resource = {
  name: "data-health",
  path: "data-health",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  property: true,
  why: { create: READ_ONLY, update: READ_ONLY, delete: READ_ONLY },
  note: "volume, quarantine, consent-drop, delivery-failure and schema-violation rates with a level (ok, warn, bad), worst first",
};
