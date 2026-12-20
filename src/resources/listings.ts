import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1420;

export const resource: Resource = {
  name: "listings",
  aliases: ["listing"],
  path: "listings",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  getById: true,
  update: "PATCH",
  why: { delete: "withdraw a listing: update <id> --data '{\"status\":\"withdrawn\"}'" },
  actions: { licenses: ["GET", "licenses"] },
  note:
    "preview: the data marketplace. list shows your listings; create --file listing.json adds a draft " +
    '(kind and source: audience_product + {"type":"audience","audienceId":…}, licensed_dataset + ' +
    '{"type":"export","dataset":"events"}, aggregate_insight + {"type":"insight","audienceId":…}); ' +
    'update <id> --data \'{"status":"published"}\' publishes (the source must be yours, at least ' +
    "minCohort people, never a network audience) and withdrawn stops new licenses; " +
    "licenses <id> shows who licensed it, until when and the units delivered",
};
