import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 410;

export const resource: Resource = {
  name: "group-token-policy",
  aliases: ["group-tokens"],
  path: "group-tokens/policy",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  singleton: true,
  why: {
    delete:
      "the policy is always there; `update --data '{\"enabled\":false}'` turns group tokens off, " +
      "and `update --data '{\"enabled\":true,\"revokedBefore\":\"<now>\"}'` revokes every outstanding token",
  },
  note:
    "list shows what a group-bound read token (the edge's POST /v1/group-tokens) may see: enabled, " +
    "groupTraits, relationshipFields, relationshipTraits, analyticsAttrs, minCount (counts under it " +
    "are banded), maxTtlSeconds and revokedBefore. update --data '{...}' replaces it (leave nothing " +
    "out you want kept; closed is the default). revokedBefore set to now is the kill switch.",
};
