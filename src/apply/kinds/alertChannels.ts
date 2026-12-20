import { createHash } from "node:crypto";
import { type Adapter, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 146;

/** What a channel is called until it is given a name: `<kind>:<first 8 hex of sha256(target)>`. Never the target. */
export const fallbackName = (kind: unknown, target: unknown) =>
  `${String(kind)}:${createHash("sha256").update(String(target)).digest("hex").slice(0, 8)}`;

async function create(ctx: Ctx, d: Item) {
  const made = (await ctx.call("POST", "observability/channels", {
    kind: d.kind,
    target: d.target,
    // IN-80: a log channel's shipping config (headers are write-only references)
    ...(d.kind === "log" ? { format: d.format, streams: d.streams, headers: d.headers } : {}),
  })) as { id?: string } | null;
  // a name the file chose; the unnamed form is derived from the target and needs no write
  if (made?.id && d.name !== fallbackName(d.kind, d.target))
    await ctx.call("PATCH", `labels/alert-channels/${enc(made.id)}`, { name: d.name });
}

// OP-85: alert channels, identified by their name (PATCH /labels/alert-channels/{id} sets it). The
// `target` (an e-mail address, or a webhook URL that carries its own token) is write-only: it is
// never compared, and the file holds it as a ${env:} or ${vault:} reference, never inline.
export const kind = {
  key: (i) => String(i.name),
  label: (r) => fallbackName(r.kind, r.target),
  metaKind: "alert-channels",
  compare: ["kind", "format", "streams"],
  writeOnly: ["target", "headers"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "observability/channels")).map((r) => ({
      ...r,
      name:
        typeof r.name === "string" && r.name && r.name !== r.kind
          ? r.name
          : fallbackName(r.kind, r.target),
    }));
  },
  create,
  // A channel cannot change in place: another kind is another channel.
  async update(ctx, d, l) {
    await ctx.call("DELETE", `observability/channels?id=${enc(String(l.id))}`);
    await create(ctx, d);
  },
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `observability/channels?id=${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `alertChannels` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Alert channels, identified by name (what a monitor's alerts go to; a `log` channel instead ships the delivery and rejected-event logs). `target` is write-only and given as a ${env:NAME} or ${vault:...} reference, because a webhook URL carries its own token; it is never compared, so a changed target is applied by removing and adding the channel. A channel that was never named is called `<kind>:<8 hex of sha256(target)>`.",
  items: {
    type: "object",
    required: ["name", "kind", "target"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      kind: { enum: ["email", "webhook", "log"] },
      format: {
        enum: ["jsonl", "loki", "otlp"],
        description: "A log channel (IN-80): the body of the lines it ships.",
      },
      streams: {
        type: "array",
        items: { enum: ["destination_deliveries", "rejected_events"] },
        minItems: 1,
        description: "A log channel: which logs it ships.",
      },
      headers: {
        type: "object",
        additionalProperties: { $ref: "#/$defs/secretRef" },
        description:
          "A log channel: headers sent with every batch (an Authorization header), each a ${env:...}, ${file:...} or ${vault:...} reference; write-only.",
      },
      target: {
        anyOf: [
          { $ref: "#/$defs/secretRef" },
          { type: "string", pattern: "^[^\\s@:/]+@[^\\s@]+$" },
        ],
        description:
          "An e-mail address, or an https webhook URL, which must be a ${env:...}, ${file:...} or ${vault:...} reference because the URL carries its own token.",
      },
    },
  },
};
