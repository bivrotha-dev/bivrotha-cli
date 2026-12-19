import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 415;

export const resource: Resource = {
  name: "sla",
  path: "billing/sla",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  flagQuery: { "--period": "period" },
  why: {
    create: "claim a credit with `bivrotha sla-claims create --data '{\"period\":\"YYYY-MM\"}'`",
    update: "the SLA month is computed from the external prober's measurements",
    delete: "the SLA month is computed from the external prober's measurements",
  },
  note:
    "the SLA month (default this month; --period YYYY-MM): attainment per covered SLO, the credit " +
    "tier it earns and the claim's status",
};
