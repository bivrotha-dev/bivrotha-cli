import { type Adapter, connectorCreate, connectorKey, connectorRemove, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 110;

export const kind = {
  key: connectorKey,
  label: connectorKey,
  property: true,
  // Secrets are sealed server-side and never listed back; mapping is not listed either.
  compare: ["propertyId", "purposes"],
  writeOnly: ["secret", "apiToken", "mapping"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "connectors"))
      .filter((r) => !r.disabled)
      .map((r) => ({ ...r, name: connectorKey(r) }));
  },
  create: connectorCreate,
  // No update route: replace (disable, then re-register with the new values and secrets).
  async update(ctx, d, l) {
    await connectorRemove(ctx, l);
    await connectorCreate(ctx, d);
  },
  remove: connectorRemove,
} satisfies Adapter;

/** JSON Schema of the `connectors` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Inbound connector sources; identity is connector/sourceKey. A change re-registers the source.",
  items: {
    type: "object",
    // A polled community source reads with its apiToken; its secret (the interactions public key) is optional.
    required: ["connector", "sourceKey"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    if: {
      required: ["connector"],
      properties: { connector: { const: "discord" } },
    },
    else: {
      required: ["secret"],
    },
    properties: {
      connector: {
        enum: [
          "atlas",
          "auth0",
          "bigcommerce",
          "brevo",
          "chargebee",
          "chatly",
          "clerk",
          "cloudflare",
          "concierge",
          "contentful",
          "crossly",
          "discord",
          "ebay",
          "envelope",
          "formflow",
          "forumulate",
          "ghost",
          "hermetica",
          "indrava",
          "launchdarkly",
          "linkyhub",
          "lucida",
          "mailgun",
          "mparticle",
          "netlify",
          "okta",
          "paddle",
          "referalli",
          "restorehub",
          "rudderstack",
          "sanity",
          "segment",
          "seolyticize",
          "ses",
          "shopify",
          "statsig",
          "stripe",
          "supabase",
          "trackified",
          "typeform",
          "vercel",
          "watchtower",
          "webflow",
          "woocommerce",
          "wordpress",
          "generic",
        ],
      },
      sourceKey: {
        type: "string",
        minLength: 1,
        maxLength: 253,
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      secret: {
        $ref: "#/$defs/secretRef",
      },
      apiToken: {
        $ref: "#/$defs/secretRef",
      },
      purposes: {
        type: "array",
        items: {
          $ref: "#/$defs/purpose",
        },
      },
      mapping: {
        type: "object",
        additionalProperties: {
          type: "string",
        },
      },
      product: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{1,31}$",
        description:
          "The envelope connector only: the id of the private catalog entry the source speaks for.",
      },
    },
  },
};
