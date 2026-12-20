import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 353;

export const resource: Resource = {
  name: "catalog-triggers",
  aliases: ["catalogs-triggers"],
  path: "catalogs/triggers",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  why: {
    delete:
      "the org always has the five triggers: switch one off with enabled false " +
      "(its counters and cursor are kept)",
  },
  note:
    "get shows each trigger with its switch, settings, lag and the last 24 hours and 7 days " +
    '(read, emitted, left out by reason); update --data \'{"triggers":{"item_price_dropped":' +
    '{"enabled":true,"minDropPct":10}},"subjectCap":{"max":5,"perSecs":86400}}\' replaces the ' +
    "triggers it names and leaves the others. Switching one on starts at the newest catalog change.",
};
