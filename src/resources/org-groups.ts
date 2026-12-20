import { need } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 11;

export const resource: Resource = {
  name: "org-groups",
  aliases: ["org-group"],
  path: "orgs",
  verbs: ["get"],
  key: "path",
  custom: {
    // OP-101: GET /orgs/{id}/children, the group of a parent org
    get: (c, a) =>
      c.mgmt(
        "GET",
        `orgs/${encodeURIComponent(need(a, 2, "bivrotha org-groups get <parentOrgId>"))}/children`,
      ),
  },
  why: {
    list: "an org group is one parent's children: get <parentOrgId>",
    create: "link an org to its payer with billing-identity (billingOrgId)",
    update: "change a child's cap with billing-identity update --data '{\"quotaCaps\":{…}}'",
    delete: "unlink a child with billing-identity delete",
  },
  note:
    "get <parentOrgId> shows the org group: the plan, and per child org its members, this month's use, " +
    "its share of the group's quotas and its own caps. Apply a config to every child with " +
    "`bivrotha apply <file> --org-group <parentOrgId>` (add --plan to print one plan per org)",
};
