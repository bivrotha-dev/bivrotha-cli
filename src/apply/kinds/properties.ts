import { type Adapter, enc, type Item, rest, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 10;

/**
 * OP-17: a change of `environment` or `testMode` needs `x-confirm-environment: <the new value>`
 * (the new environment; `test` or `live` for a test-mode change alone). The plan shows the field,
 * so apply sends the header itself; the approval policy still gates it as a sensitive change.
 */
export function environmentConfirm(d: Item, live: Item): string | undefined {
  if (typeof d.environment === "string" && d.environment !== live.environment) return d.environment;
  if (typeof d.testMode === "boolean" && d.testMode !== (live.testMode === true))
    return d.testMode ? "test" : "live";
  return undefined;
}

export const kind = rest("properties", {
  update: async (ctx, d, l) => {
    const confirm = environmentConfirm(d, l);
    await ctx.call(
      "PUT",
      `properties/${enc(String(l.id))}`,
      without(d, "property"),
      confirm ? { "x-confirm-environment": confirm } : undefined,
    );
  },
  create: async (ctx, d) => {
    const body = ctx.org ? { orgId: ctx.org, ...d } : d;
    const made = (await ctx.call("POST", "properties", body)) as { id?: string } | null;
    // guestRetentionDays is set on update only (the create body does not take it)
    if (d.guestRetentionDays != null && made?.id)
      await ctx.call("PUT", `properties/${encodeURIComponent(made.id)}`, {
        guestRetentionDays: d.guestRetentionDays,
      });
  },
}) satisfies Adapter;

/** JSON Schema of the `properties` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      nicheNode: {
        type: ["string", "null"],
        maxLength: 200,
      },
      secondaryNicheNode: {
        type: ["string", "null"],
        maxLength: 200,
        description:
          "A second niche (a taxonomy node) for a property that spans two; network block lists match a property by either niche.",
      },
      sharingMode: {
        enum: ["private", "network", "collab"],
        description: "Sensitive: may need a second approver (CFG-8).",
      },
      dataRegion: {
        enum: ["us", "eu", "uk", "apac", null],
        description:
          "CON-9: pins the property's data to one region; only that region's edge accepts its traffic. null follows the org. Sensitive (CFG-8).",
      },
      environment: {
        enum: ["dev", "staging", "prod"],
        description:
          "OP-17: changing it is a sensitive change (a second approver may be needed); apply sends x-confirm-environment itself. With environment isolation on, a change across environment spaces is refused (409 environment_change_moves_data): clone the property instead.",
      },
      testMode: {
        type: "boolean",
        description:
          "Test mode: every call to the property, its public key included, is a test call; the edge keeps test events out of profiles, audiences, destinations, billing and the network. Switching it is a sensitive change (OP-17).",
      },
      timezone: {
        type: "string",
        maxLength: 64,
        description:
          "EV-30: IANA time zone (for example America/Los_Angeles) that defines the property's day: daily event budgets reset at its local midnight and analytics days start there. Default UTC.",
      },
      guestRetentionDays: {
        type: ["integer", "null"],
        minimum: 1,
        maximum: 395,
        description:
          "PF-21: days an anonymous (guest) profile of the property is kept after its last event (default 30). Above 30 only while the visitor's consent receipt is live; cannot exceed the org's event retention. null follows the org default.",
      },
      trustedProxies: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 20,
        description:
          "ID-8: egress IPs or CIDRs of your own first-party proxy; the edge reads the visitor's address from its X-Forwarded-For.",
      },
    },
  },
};
