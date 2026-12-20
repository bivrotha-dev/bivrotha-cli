import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 498;

const READ_ONLY = "the report is computed from the suggestions shown and what people did with them";

export const resource: Resource = {
  name: "suggestions-report",
  aliases: ["suggestions"],
  path: "suggestions/report",
  verbs: ["list"],
  key: "feature",
  flagQuery: { "--from": "from", "--to": "to", "--feature": "feature", "--model": "model" },
  singleton: true,
  why: {
    get: "the report is one document: list answers it",
    create: READ_ONLY,
    update: READ_ONLY,
    delete: READ_ONLY,
  },
  note:
    "how generated suggestions perform: list [--from ISO] [--to ISO] [--feature listing_draft] " +
    "[--model m] shows shown, accepted, edited, rejected and converted per feature, model and " +
    "variant, with the acceptance, edit and reject rates, the average edit distance, the fields " +
    "edited, the reject reasons, revenue and the acceptance lift of each experiment arm",
};
