import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1165;

export const resource: Resource = {
  name: "security-policy-report",
  path: "security-policy/report",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  why: {
    create: "it is computed from the credentials: change them, or the policy, instead",
    update: "it is computed from the credentials: change them, or the policy, instead",
    delete: "it is computed from the credentials: change them, or the policy, instead",
  },
  note:
    "keys without expiry, keys over maxKeyLifetimeDays, and the counts of SCIM tokens without " +
    "expiry and tokens over maxTokenLifetimeDays: one call answers the audit question",
};
