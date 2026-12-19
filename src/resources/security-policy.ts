import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1164;

export const resource: Resource = {
  name: "security-policy",
  aliases: ["security-policies"],
  path: "security-policy",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  why: { delete: "every org has one security policy: update it with null / [] to clear a field" },
  note:
    "list/get show the org's credential lifetime caps and IP allow list; update --data " +
    '\'{"maxKeyLifetimeDays":90,"maxTokenLifetimeDays":30,"allowedIps":["198.51.100.0/24"]}\' ' +
    "sets the fields sent (owners only; null clears a cap, [] clears the list; an allow list " +
    "that excludes your own address is refused). Keys then default to 365 days; " +
    '--data \'{"expiresInDays":null}\' on keys create asks for a key that never expires, which ' +
    "an org with maxKeyLifetimeDays refuses",
};
