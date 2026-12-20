import { type Adapter, enc, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 36;

const sorted = (v: unknown) => (Array.isArray(v) ? [...(v as string[])].sort() : v);

// API-14: management webhooks, identified by their url. The signing secret is issued by the server
// when the webhook is created (rotate it with POST /webhooks/{id}/secret/rotate) and is never in the file.
export const kind = {
  key: (i) => String(i.url),
  label: (r) => String(r.url),
  metaKind: "webhooks",
  // the webhook has its own description; only labels go through the labels route
  metaFields: ["labels"],
  compare: ["events", "description", "enabled"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "webhooks")).map((r) => ({
      ...r,
      name: String(r.url),
      events: sorted(r.events),
    }));
  },
  view: (d) => ({ ...d, ...(d.events === undefined ? {} : { events: sorted(d.events) }) }),
  async create(ctx, d) {
    const made = (await ctx.call("POST", "webhooks", {
      orgId: ctx.org,
      ...without(d, "name", "enabled"),
    })) as { id?: string } | null;
    // a webhook is created enabled
    if (d.enabled === false && made?.id)
      await ctx.call("PATCH", `webhooks/${enc(made.id)}`, { enabled: false });
  },
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `webhooks/${enc(String(l.id))}`, without(d, "name", "url"))),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `webhooks/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `webhooks` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Management webhooks (API-14), identified by their https url. The signing secret is issued by the server and never in the file; rotate it with `bivrotha webhooks rotate-secret`.",
  items: {
    type: "object",
    required: ["url"],
    additionalProperties: false,
    properties: {
      name: { type: "string", description: "Display name in the plan; defaults to the url." },
      url: { type: "string", pattern: "^https://", maxLength: 2000 },
      events: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: { type: "string", minLength: 1 },
        description:
          "Event types, exact or a prefix such as config.* or *; GET /webhooks/event-types lists them. Default: *.",
      },
      description: { type: ["string", "null"], maxLength: 500 },
      enabled: {
        type: "boolean",
        description:
          "false pauses deliveries; true re-enables a webhook that was disabled after failures.",
      },
    },
  },
};
