import { optPid } from "./_item.ts";
import { type Adapter, enc, type Item, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 287;

/** The policy fields only the CLI reads (apply --rotate-due); the API never sees them. */
const POLICY = ["rotateEveryDays", "rotateOverlapHours"];

const sorted = (v: unknown) => (Array.isArray(v) ? [...(v as string[])].sort() : v);

// API-5, API-11: API keys, identified by their name (an unnamed key cannot be managed). The file
// manages the metadata of keys that exist (property, scopes, IP allow list, description, labels, test
// mode) and a rotation policy; it never creates a key, because the secret is shown once, and never
// holds one. `bivrotha keys issue` creates it; `apply --rotate-due --secrets-out` rotates it.
export const kind = {
  key: (i) => String(i.name),
  after: ["properties"],
  compare: ["propertyId", "scopes", "allowedIps", "description", "labels", "testMode"],
  writeOnly: POLICY,
  async list(ctx) {
    // a rotation leaves the old key valid for its overlap: of two keys of one name the newer is the key
    const byName = new Map<string, Item>();
    for (const r of rowsOf(await ctx.call("GET", "keys"))) {
      if (r.revokedAt || typeof r.name !== "string" || !r.name) continue;
      const have = byName.get(r.name);
      if (!have || String(r.createdAt) > String(have.createdAt))
        byName.set(r.name, {
          ...r,
          name: r.name,
          scopes: sorted(r.scopes),
          allowedIps: sorted(r.allowedIps),
        });
    }
    return [...byName.values()];
  },
  view: (d) => ({
    ...d,
    ...(d.scopes === undefined ? {} : { scopes: sorted(d.scopes) }),
    ...(d.allowedIps === undefined ? {} : { allowedIps: sorted(d.allowedIps) }),
  }),
  async create(_ctx, d) {
    throw new Error(
      `keys/${d.name}: create it with "bivrotha keys issue" (the secret is shown once); the file manages metadata only`,
    );
  },
  async update(ctx, d, l) {
    const propertyId = optPid(ctx, d);
    if (propertyId && l.propertyId && propertyId !== l.propertyId)
      throw new Error(
        `keys/${d.name}: a key cannot move to another property; issue a new key there and remove this one`,
      );
    await ctx.call(
      "PATCH",
      `keys/${enc(String(l.id))}`,
      without(d, "name", "property", "propertyId", ...POLICY),
    );
  },
  remove: async (ctx, l) => void (await ctx.call("DELETE", `keys/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `keys` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "API keys, identified by name; an unnamed key is not manageable. The file sets the metadata of keys that exist and never creates one (the secret is shown once: `bivrotha keys issue`), never holds a secret. `rotateEveryDays` makes the plan print `rotation due` once the key is older; `apply --rotate-due --secrets-out <file>` rotates it and writes `NAME=secret` to the file (mode 0600), never to the log. --prune revokes a key the file leaves out. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      scopes: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description:
          "Key scopes (ingest, read, ..., or a source:/tag: label); a full scope needs an approval when the org gates keys.full_scope.",
      },
      allowedIps: {
        type: "array",
        maxItems: 100,
        items: { type: "string" },
        description: "IP addresses or CIDR ranges the key may be used from; empty = any.",
      },
      description: { type: ["string", "null"], maxLength: 500 },
      labels: { type: "object", additionalProperties: { type: "string", maxLength: 200 } },
      testMode: { type: "boolean" },
      rotateEveryDays: {
        type: "integer",
        minimum: 1,
        maximum: 3650,
        description:
          "Rotation policy, read by the CLI: the plan says `rotation due` when the key is older.",
      },
      rotateOverlapHours: {
        type: "integer",
        minimum: 0,
        maximum: 720,
        default: 24,
        description:
          "How long the old key stays valid after `--rotate-due` (0 revokes it at once).",
      },
    },
  },
};
