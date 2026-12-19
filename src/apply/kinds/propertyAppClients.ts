import { type Adapter, byProperty, enc, type Item, pid, propIds } from "./_lib.ts";

/** Position in the apply order: right after propertyOrigins (11), which it sits beside. */
export const order = 12;

type Client = {
  platform?: string;
  appId?: string;
  attestation?: { provider?: string; teamId?: string; credential?: string } | null;
};

/** What the plan compares: the apps without their ids and write-only credentials, ordered by app id. */
const shape = (v: unknown) =>
  ((v as Client[] | undefined) ?? [])
    .map((c) => ({
      platform: c.platform,
      appId: c.appId,
      ...(c.attestation
        ? {
            attestation: {
              provider: c.attestation.provider,
              ...(c.attestation.teamId ? { teamId: c.attestation.teamId } : {}),
            },
          }
        : {}),
    }))
    .sort((a, b) => String(a.appId).localeCompare(String(b.appId)));

const url = (ctx: Parameters<typeof pid>[0], d: Item) =>
  `properties/${enc(pid(ctx, d))}/app-clients`;

/** PUT replaces the apps and the mode. A credential not given is kept by the server when one is stored. */
const write = (ctx: Parameters<typeof pid>[0], d: Item) =>
  ctx
    .call(
      "PUT",
      url(ctx, d),
      { orgId: ctx.org, mode: d.mode ?? "visitor_token", clients: d.clients ?? [] },
      ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined,
    )
    .then(() => undefined);

export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  compare: ["mode", "clients"],
  view: (d) => ({ ...d, mode: d.mode ?? "visitor_token", clients: shape(d.clients) }),
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      const doc = (await ctx.call("GET", `properties/${enc(p)}/app-clients`)) as {
        mode?: string;
        clients?: Client[];
      } | null;
      if (doc) out.push({ name: p, propertyId: p, mode: doc.mode, clients: shape(doc.clients) });
    }
    return out;
  },
  create: write,
  update: (ctx, d) => write(ctx, d),
  // no remove: a property always has a mode, so removing the key from the file leaves it as it is
} satisfies Adapter;

/** JSON Schema of the `propertyAppClients` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The native apps of a property and what a public-key call with no Origin must prove (CS-80). The list is the whole set: apps not listed are removed. A credential for android_integrity is write-only: it is sealed by the server and compared by nothing, so changing it needs a new apply with the new value. Prod properties need --confirm-env prod.",
  items: {
    type: "object",
    required: ["mode"],
    anyOf: [{ required: ["property"] }, { required: ["propertyId"] }],
    additionalProperties: false,
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      mode: {
        enum: ["open", "visitor_token", "attested"],
        description:
          "open: nothing is proven; visitor_token: every write carries a visitor token minted for its anonymous id; attested: every call carries an app token issued after a platform attestation.",
      },
      clients: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          required: ["platform", "appId"],
          additionalProperties: false,
          properties: {
            id: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
            platform: { enum: ["ios", "android", "other"] },
            appId: {
              type: "string",
              description: "The bundle id or package name the app sends as X-Bivrotha-App.",
            },
            attestation: {
              type: ["object", "null"],
              required: ["provider"],
              additionalProperties: false,
              properties: {
                provider: { enum: ["ios_attest", "android_integrity"] },
                teamId: { type: "string", pattern: "^[A-Za-z0-9]{10}$" },
                credential: {
                  $ref: "#/$defs/secretRef",
                  description:
                    "android_integrity: the service account key (JSON), as ${file:./key.json}.",
                },
              },
            },
          },
        },
      },
    },
  },
};
