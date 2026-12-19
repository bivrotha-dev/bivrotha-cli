import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 510;

export const resource: Resource = {
  name: "usage",
  path: "usage",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  property: true,
  flagQuery: { "--days": "days", "--hours": "hours" },
  why: {
    create: "usage is counted from the events the platform stored",
    update: "usage is counted from the events the platform stored",
    delete: "usage is counted from the events the platform stored",
  },
  note: "events per property and event name, split into accepted, quarantined, droppedConsent and rejected; --days n (default 30) or --hours n",
};
