import type { Resource } from "./_types.ts";
import { readBody } from "../resources.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 323;

export const resource: Resource = {
  name: "consent-notices",
  path: "consent/notices",
  verbs: [],
  key: "propertyId",
  property: true,
  custom: {
    // POST /consent/notices/impact: what a notice list would do before it is saved (CS-18)
    impact: (c, a) =>
      c.mgmt("POST", "consent/notices/impact", {
        body: {
          orgId: c.ctx.org,
          ...(c.ctx.property ? { propertyId: c.ctx.property } : {}),
          ...readBody(a),
        },
      }),
  },
  why: {
    list: "the list is part of the consent settings: consent-settings get",
    get: "the list is part of the consent settings: consent-settings get",
    create: "set notices with consent-settings update --data '{\"propertyId\":..,\"notices\":[..]}'",
    update: "set notices with consent-settings update --data '{\"propertyId\":..,\"notices\":[..]}'",
    delete: "remove the list with consent-settings update --data '{\"propertyId\":..,\"notices\":[]}'",
  },
  note:
    "impact [--property id] --data '{\"notices\":[{\"version\":\"v2\",\"effectiveAt\":\"2027-01-01T00:00:00Z\"," +
    "\"material\":true,\"graceDays\":30}]}': for each material version, how many people hold a grant that " +
    "turns stale and what share of the people who consented that is; reads only, nothing is saved. " +
    "Without notices in --data it measures the saved list",
};
