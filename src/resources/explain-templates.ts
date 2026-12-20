import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 357;

export const resource: Resource = {
  name: "explain-templates",
  aliases: ["explanations"],
  path: "explain-templates",
  verbs: ["list", "update", "delete"],
  key: "locale",
  update: "PUT-collection",
  orgBody: true,
  why: {
    get: "list shows every code with the shipped sentence and the org's own",
    create: "update sets a sentence: it is created the first time it is sent",
  },
  note:
    "list --locale es shows every code with the shipped sentence, the org's own text and the one in " +
    'force; update --data \'{"locale":"en","templates":{"interest_events":"You {verb} {count} {label} pieces."}}\' ' +
    "sets a sentence (null removes it; at most 300 characters, only the placeholders the code " +
    "allows, else 422 invalid_template); delete <locale> removes the org's sentences of a locale",
};
