import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 30;

export const resource: Resource = {
  name: "keys",
  aliases: ["key"],
  path: "keys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  property: true,
  actions: { rotate: ["POST", "rotate"], revoke: ["DELETE", ""] },
  actionFlags: { rotate: { "--overlap-hours": "overlapHours" } },
  note:
    "delete and revoke are the same call; rotate --overlap-hours <n> keeps the old key valid " +
    "for n hours (overlapHours, default 24, 0 = revoke now); the valid scopes are KeyScope in " +
    "`bivrotha api GET /openapi.json`",
};
