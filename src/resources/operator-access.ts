import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1359;

export const resource: Resource = {
  name: "operator-access",
  aliases: ["support-access"],
  path: "operator-access",
  verbs: ["list"],
  key: "path",
  flagQuery: { "--status": "filter[status]" },
  actions: {
    approve: ["POST", "approve"],
    deny: ["POST", "deny"],
    revoke: ["POST", "revoke"],
  },
  why: {
    get: "list shows every request with its status",
    create: "Bivrotha staff ask for access; you approve or deny it",
    update: "approve, deny or revoke a request",
    delete: "revoke ends an active grant at once",
  },
  note:
    "the requests Bivrotha staff made for access to the org. list [--status pending]; " +
    "approve <id> | deny <id> (owners) decide a pending request; revoke <id> ends an active grant at once. " +
    "Whether staff may ask at all is the org's supportAccess (allowed, on_approval, never): " +
    "bivrotha orgs update <id> --data '{\"supportAccess\":\"never\"}'. Every step is in the audit log as operator.*",
};
