import { type Adapter, enc, rest, without } from "./_lib.ts";

/** Position in the apply order. A new kind picks a free number. */
export const order = 1300;

// OP-84: log drains ship a stream to an https intake or an S3-compatible bucket. Secret values go in
// by ${env:...} reference, are sealed server-side and never read back, so they are not compared. The
// kind and stream are fixed when a drain is created: changing either replaces the drain.
export const kind = rest("log-drains", {
  compare: ["kind", "stream", "config", "enabled"],
  writeOnly: ["secrets"],
  update: async (ctx, d, l) => {
    if (d.kind !== l.kind || d.stream !== l.stream) {
      await ctx.call("DELETE", `log-drains/${enc(String(l.id))}`);
      await ctx.call("POST", "log-drains", without(d, "property", "enabled"));
      return;
    }
    await ctx.call(
      "PATCH",
      `log-drains/${enc(String(l.id))}`,
      without(d, "property", "kind", "stream"),
    );
  },
}) satisfies Adapter;

/** JSON Schema of the `logDrains` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Log drains (OP-84): ship the requests, deliveries, alerts or audit stream to an https intake or an S3-compatible bucket. Secret values only by reference; they are sealed server-side and never read back. Changing kind or stream replaces the drain.",
  items: {
    type: "object",
    required: ["name", "kind", "stream", "config"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 80 },
      kind: { enum: ["https", "object_storage"] },
      stream: { enum: ["requests", "deliveries", "alerts", "audit"] },
      config: {
        type: "object",
        description: "https: url, authHeader. object_storage: endpoint, bucket, region, prefix.",
        additionalProperties: { type: "string", maxLength: 2048 },
      },
      secrets: {
        type: "object",
        description:
          "https: token. object_storage: accessKeyId, secretAccessKey. Name -> ${env:...} / ${file:...} / ${vault:...} reference.",
        additionalProperties: { $ref: "#/$defs/secretRef" },
      },
      enabled: { type: "boolean" },
    },
  },
};
