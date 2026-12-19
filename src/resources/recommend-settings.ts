import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 352;

export const resource: Resource = {
  name: "recommend-settings",
  aliases: ["signal-weights"],
  path: "recommend/settings",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  why: {
    delete:
      "the org always has settings: send null for an entry (or a whole consumer) to put it " +
      "back to its published default",
  },
  note:
    "get shows the weights in effect (taste, popularity, learned), the published defaults and the " +
    'default size system; update --data \'{"signalWeights":{"popularity":{"offer_made":10}}}\' ' +
    'merges per consumer and event (0 to 20; null resets), --data \'{"sizeSystem":"US"}\' sets the ' +
    "size system",
};
