import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1452;

export const resource: Resource = {
  name: "sender-domains",
  aliases: ["sender-domain"],
  path: "sender-domains",
  verbs: ["list", "get", "create", "delete"],
  key: "path",
  getById: true,
  orgBody: true,
  actions: { verify: ["POST", "verify"] },
  why: { update: "delete the domain and add it again" },
  note:
    'create --data \'{"domain":"mail.example.com","fromLocal":"privacy"}\' returns the DKIM, SPF and ' +
    "return-path records to publish; verify <domain> asks the mail provider to check them. Once " +
    "verified, the org's privacy mail and invitations come from <fromLocal>@<domain>",
};
