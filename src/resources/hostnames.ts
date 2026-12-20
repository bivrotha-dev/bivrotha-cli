import { str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 450;

export const resource: Resource = {
  name: "hostnames",
  aliases: ["hostname"],
  path: "hostnames",
  verbs: ["list", "get", "create", "delete"],
  key: "path",
  getById: true,
  // GET hostnames/<hostname> refreshes the verification and certificate status from the edge provider
  actions: { verify: ["GET", ""] },
  custom: {
    // `add <hostname> [--purpose edge|pages|preference_centre]`: --purpose pages serves the preference
    // centre and the rights portal in the org's branding on the host (OP-103)
    add: (c, a) => {
      const hostname = a.pos[2];
      if (!hostname) throw usage("usage: bivrotha hostnames add <hostname> [--purpose edge|pages]");
      return c.mgmt("POST", "hostnames", {
        body: {
          hostname,
          ...(c.ctx.property ? { propertyId: c.ctx.property } : {}),
          ...(str(a, "--purpose") ? { purpose: str(a, "--purpose") } : {}),
        },
      });
    },
  },
  why: { update: "delete the hostname and register it again" },
  note:
    'create --data \'{"hostname":"data.example.com","propertyId":"<id>"}\' registers a CNAME on the edge; ' +
    '"purpose":"preference_centre" serves the hosted preference centre on the host instead of collection; ' +
    "add <hostname> --purpose pages serves the preference centre at / and the rights portal at /rights " +
    "in the org's branding (purpose edge is collection); " +
    "verify <hostname> re-checks DNS and the certificate",
};
