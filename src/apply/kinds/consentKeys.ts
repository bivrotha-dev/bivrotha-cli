import { type Adapter, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 221;

type K = Record<string, unknown>;
/** A key with the API's defaults filled in and a stable order, so YAML and live compare equal. */
const keyView = (k: K): K => ({
  kid: k.kid,
  kty: k.kty ?? "OKP",
  crv: k.crv ?? "Ed25519",
  x: k.x,
  use: k.use ?? "any",
  notBefore: k.notBefore ?? null,
  notAfter: k.notAfter ?? null,
  label: k.label ?? null,
});
const keysOf = (v: unknown): K[] =>
  (Array.isArray(v) ? (v as K[]) : [])
    .map(keyView)
    .sort((a, b) => String(a.kid).localeCompare(String(b.kid)));

// CS-24: the public keys that verify a property's consent webhooks, receipts and signed writes.
export const kind = perProperty("consent/cmp-keys", "consent signing keys API (CS-24)", {
  // a property with no keys uses the deployment key: nothing to manage
  read: (doc) => (Array.isArray(doc.keys) && doc.keys.length ? { keys: keysOf(doc.keys) } : null),
  body: (d, p) => ({ propertyId: p, keys: keysOf(d.keys) }),
  putPath: "consent/cmp-keys",
  view: (d) => ({ ...d, keys: keysOf(d.keys) }),
}) satisfies Adapter;

/** JSON Schema of the `consentKeys` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The consent signing keys of one property (CS-24): PUT /consent/cmp-keys replaces its set. Public Ed25519 keys only; with none the deployment key applies. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["keys"],
    anyOf: [{ required: ["property"] }, { required: ["propertyId"] }],
    additionalProperties: false,
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      keys: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          required: ["kid", "x"],
          additionalProperties: false,
          properties: {
            kid: {
              type: "string",
              pattern: "^[A-Za-z0-9._-]{1,64}$",
              description: "Key id the consent platform names in X-Consent-Kid.",
            },
            kty: { const: "OKP" },
            crv: { const: "Ed25519" },
            x: {
              type: "string",
              pattern: "^[A-Za-z0-9_-]{43}$",
              description: "The 32-byte Ed25519 public key, base64url without padding.",
            },
            use: {
              enum: ["cmp", "api", "any"],
              description:
                "cmp: webhooks and receipts; api: signed PUT /v1/consent/{subject}; any (default): both.",
            },
            notBefore: { type: ["string", "null"], format: "date-time" },
            notAfter: {
              type: ["string", "null"],
              format: "date-time",
              description: "Signs until this time; receipts issued before it stay verified.",
            },
            label: { type: ["string", "null"], maxLength: 200 },
          },
        },
      },
    },
  },
} as const;
