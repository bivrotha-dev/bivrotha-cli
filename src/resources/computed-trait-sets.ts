import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 231;

export const resource: Resource = {
  name: "computed-trait-sets",
  aliases: ["trait-sets"],
  path: "computed-traits/sets",
  verbs: ["list"],
  key: "path",
  actions: { install: ["POST", ""] },
  actionFlags: { install: { "--version": "version", "--merge": "merge" } },
  note:
    "installable sets of computed traits (listing_priors, conversation_signals): list shows each " +
    "set's version, events it reads and how many of its traits the org has; install <name> " +
    "[--version 1] [--merge true] writes them (merge keeps traits the org already has) and lists " +
    "the events the org has not sent or registered yet",
};
