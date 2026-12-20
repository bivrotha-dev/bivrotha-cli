import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1421;

export const resource: Resource = {
  name: "licenses",
  aliases: ["license"],
  path: "licenses",
  verbs: ["list", "get", "create"],
  key: "path",
  getById: true,
  why: { update: "a license is not edited", delete: "a license ends at its expiry" },
  actions: {
    activate: ["POST", "activate"],
    export: ["POST", "exports"],
    insight: ["GET", "insight"],
    deliveries: ["GET", "deliveries"],
  },
  actionFlags: {
    activate: { "--destination": "destinationId" },
    export: { "--export": "exportId" },
  },
  actionBody: ["activate", "export"],
  note:
    "preview: licenses you hold. create --data '{\"listingId\":\"…\"}' licenses a published listing; " +
    "activate <id> --destination <destination id> syncs a licensed audience to your destination; " +
    "export <id> --export <warehouse export id> writes a licensed dataset to it; insight <id> reads " +
    "an insight's aggregates; deliveries <id> shows how it is delivered and the units sent. Only " +
    "people with a verified receipt for every permitted purpose are delivered",
};
