import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 498;

export const resource: Resource = {
  name: "suggestions-report",
  aliases: ["suggestions"],
  path: "suggestions/report",
  verbs: ["list"],
  key: "feature",
  flagQuery: { "--from": "from", "--to": "to", "--feature": "feature", "--model": "model" },
  singleton: true,
  note:
    "how generated suggestions perform: list [--from ISO] [--to ISO] [--feature listing_draft] " +
    "[--model m] shows shown, accepted, edited, rejected and converted per feature, model and " +
    "variant, with the acceptance, edit and reject rates, the average edit distance, the fields " +
    "edited, the reject reasons, revenue and the acceptance lift of each experiment arm",
};
