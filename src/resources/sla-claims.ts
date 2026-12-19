import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 416;

export const resource: Resource = {
  name: "sla-claims",
  path: "billing/sla/claims",
  verbs: ["create"],
  key: "path",
  orgBody: true,
  why: {
    list: "read the claim's status with `bivrotha sla --period YYYY-MM`",
    get: "read the claim's status with `bivrotha sla --period YYYY-MM`",
    update: "a claim cannot be changed",
    delete: "a claim cannot be withdrawn",
  },
  note:
    "create --data '{\"period\":\"YYYY-MM\"}' claims the SLA credit for a closed month (owner " +
    "only, within 30 days after it ends): a negative line on the next open invoice",
};
