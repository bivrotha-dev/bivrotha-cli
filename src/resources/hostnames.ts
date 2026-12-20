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
  why: { update: "delete the hostname and register it again" },
  note:
    'create --data \'{"hostname":"data.example.com","propertyId":"<id>"}\' registers a CNAME on the edge; ' +
    '"purpose":"preference_centre" serves the hosted preference centre on the host instead of collection; ' +
    "verify <hostname> re-checks DNS and the certificate",
};
