import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 900;

// MK-56: the org's own identifier kinds. `bivrotha identity kinds ...` (commands/identity-kinds.ts)
// is the friendlier front; this is the same route as a plain resource.
export const resource: Resource = {
  name: "identity-kinds",
  aliases: ["identity-kind", "identifier-kinds"],
  path: "identity/kinds",
  verbs: ["list", "create", "update", "delete"],
  key: "name",
  create: "PUT",
  update: "PUT-collection",
  why: { get: "list shows every kind, there are few of them" },
  note: "update <name> --data '{\"mayMerge\":true,\"verifiedOnly\":true}' upserts; delete is 409 kind_in_use while its ids are stored",
};
