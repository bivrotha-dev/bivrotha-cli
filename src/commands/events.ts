import { readFileSync, writeFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { eventIdFrom } from "../event-id.ts";
import { client, envelope } from "../http.ts";
import { fromHistory, HISTORY_SOURCES, type HistorySource } from "../import/history.ts";
import { nextStep, outputMode, render, streamLine } from "../output.ts";
import { readBody } from "../resources.ts";
import { fixFor } from "../rules.ts";
import type { Env } from "./env.ts";
import { eventsDelete, useEdge } from "./events-delete.ts";
import { excludeEvents } from "./events-exclude.ts";
import { heldAction, heldEvents } from "./events-held.ts";
import { importPacer, importStatus } from "./events-import-status.ts";
import { replaceEvent } from "./events-replace.ts";
import { retractEvents } from "./events-retract.ts";
import { eventSensitiveTerms, sensitivityCheck } from "./events-sensitivity.ts";
import { eventDeletions, restoreEvents } from "./restore.ts";

const EVENT_SUBS =
  "send|id|tail|last|list|counts|get|held|replay|discard|import|import-status|delete|exclude|replace|retract|deletions|restore|refund|refund-delete|refunds|revenue|gmv|policy|quarantine|schema-settings|violations|traces|explain|record|sensitivity-check|sensitive-terms";

/** Today's budget use of `events policy usage` (EV-68): one row per event name, fullest first. */
export function usageRows(policy: unknown): Record<string, unknown>[] {
  type Usage = Record<string, { used: number; budget: number }>;
  const usage = (policy as { usage?: Usage } | null)?.usage ?? {};
  return Object.entries(usage)
    .map(([event, u]) => ({
      event,
      ...u,
      percent: u.budget > 0 ? Math.round((u.used / u.budget) * 100) : 0,
    }))
    .sort((x, y) => y.percent - x.percent || (x.event < y.event ? -1 : 1));
}

/** Body of `events quarantine release` (EV-68): the held events of a budget, optionally one name and a window. */
export function releaseBody(a: Args): Record<string, unknown> {
  const limit = str(a, "--limit");
  const n = limit === undefined ? undefined : Number(limit);
  if (n !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 100_000))
    throw usage("--limit is a whole number from 1 to 100000");
  const pairs: [string, unknown][] = [
    ["reason", "policy:over_budget"],
    ["eventName", str(a, "--name")],
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
    ["limit", n],
    ["dryRun", has(a, "--dry-run") ? true : undefined],
  ];
  return Object.fromEntries(pairs.filter(([, v]) => v !== undefined));
}

/** Query of `events list` (EV-31): flags -> GET /v1/events on the edge. */
export function listQuery(a: Args): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["status", str(a, "--status")],
    ["subject", str(a, "--subject")],
    ["eventName", str(a, "--name")],
    ["reason", str(a, "--reason")],
    ["source", str(a, "--source")],
    ["traceId", str(a, "--trace-id")],
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
    ["cursor", str(a, "--cursor")],
    ["limit", str(a, "--limit") ?? (has(a, "--all") ? "500" : undefined)],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

interface DryReceipt {
  status?: string;
  engineConsent?: {
    decision?: string;
    reason?: string;
    purposesKept?: string[];
    purposesDropped?: { purpose: string; reason: string }[];
  };
  identity?: {
    skipped?: string;
    profileId?: string | null;
    wouldCreate?: boolean;
    wouldLink?: unknown[];
    wouldMerge?: { eventsMoved: number }[];
    conflict?: { reason: string } | null;
    frozen?: boolean;
  };
  destinations?: { name: string; wouldSend: boolean; reason?: string }[];
}

/** The three lines `events send --dry-run` prints (EV-24): consent, identity, destinations. */
export function dryRunSummary(r: DryReceipt | undefined): string[] {
  const c = r?.engineConsent;
  const kept = c?.purposesKept?.join(",") || "none";
  const dropped = c?.purposesDropped?.map((d) => `${d.purpose} (${d.reason})`).join(", ");
  const consent = c
    ? `consent: ${c.decision} (${c.reason}); kept ${kept}${dropped ? `; dropped ${dropped}` : ""}`
    : "consent: not reported by this edge";
  const i = r?.identity;
  let identity = "identity: not shown (needs a server key)";
  if (i?.skipped) identity = `identity: skipped (${i.skipped})`;
  else if (i) {
    const merges = i.wouldMerge ?? [];
    const moved = merges.reduce((n, m) => n + m.eventsMoved, 0);
    const acts = [
      i.wouldCreate ? "create a profile" : `land on profile ${i.profileId}`,
      ...(i.wouldLink?.length ? [`link ${i.wouldLink.length} key(s)`] : []),
      ...(merges.length ? [`merge ${merges.length} profile(s), ${moved} event(s) move`] : []),
      ...(i.conflict ? [`conflict: ${i.conflict.reason}`] : []),
      ...(i.frozen ? ["cluster is frozen"] : []),
    ];
    identity = `identity: would ${acts.join(", ")}`;
  }
  const label = (d: NonNullable<DryReceipt["destinations"]>[number]) =>
    d.wouldSend ? d.name : `${d.name} (held back: ${d.reason ?? "no consent"})`;
  const ds = (r?.destinations ?? []).map(label).join(", ");
  return [consent, identity, `destinations: ${ds || "none"}`];
}

/** Query of `events counts` (OP-66): flags -> GET /v1/events/counts on the edge. */
export function countsQuery(a: Args): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
    ["fromId", str(a, "--from-id")],
    ["toId", str(a, "--to-id")],
    ["bucket", str(a, "--bucket")],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

type Counts = {
  total?: number;
  byStatus?: Record<string, number>;
  buckets?: { start: string; total: number; byStatus: Record<string, number> }[];
};

/** One bucket of `events counts` as a table row: the start, the total and every status that has events. */
export function countsRow(b: { start: string; total: number; byStatus: Record<string, number> }) {
  return {
    start: b.start,
    total: b.total,
    ...Object.fromEntries(Object.entries(b.byStatus).filter(([, n]) => n > 0)),
  };
}

/** The ids of an `events get --file`: one per line, blank lines and # comments skipped. */
export function idsFromFile(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean);
}

/** POST /v1/events/fates takes up to 1000 ids per call. */
export function chunk<T>(xs: T[], n = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

type Fate = Record<string, unknown> & {
  purposes?: { claimed?: string[]; kept?: string[]; dropped?: string[] };
  warnings?: { path: string; rule: string }[];
};

/** One fate as a row for a human: where it came from, what consent kept and dropped, and when. */
export function fateRow(f: Fate): Record<string, unknown> {
  const list = (v: string[] | undefined) => (v?.length ? v.join(",") : "");
  return {
    id: f.id,
    status: f.status,
    reason: f.reason ?? "",
    event: f.eventName ?? "",
    source: f.source ?? "",
    lane: f.lane ?? "",
    claimed: list(f.purposes?.claimed),
    kept: list(f.purposes?.kept),
    dropped: list(f.purposes?.dropped),
    warnings: (f.warnings ?? []).map((w) => `${w.path}:${w.rule}`).join(","),
    traceId: f.traceId ?? "",
    fix: fixFor(f.reason as string | undefined) ?? "",
    late: f.late ? "yes" : "",
    receivedAt: f.receivedAt ?? "",
    processedAt: f.processedAt ?? "",
    storedAt: f.storedAt ?? "",
  };
}

/**
 * Body of `events schema-settings set`: --data/--file, then `--event <name>` and each
 * `--item-field <path>` (a field that describes an item, not the person: CS-59), merged over it.
 */
export function schemaSettingsBody(a: Args): Record<string, unknown> {
  const body = readBody(a);
  const event = str(a, "--event");
  if (event) body.eventName = event;
  const mode = str(a, "--aspects");
  if (mode !== undefined) {
    if (!["auto", "explicit", "off", "inherit"].includes(mode))
      throw usage("--aspects auto|explicit|off|inherit");
    body.aspects = mode === "inherit" ? null : mode;
  }
  const items = a.all.get("--item-field") ?? [];
  if (items.length)
    body.subjectMatter = {
      ...((body.subjectMatter as Record<string, string> | undefined) ?? {}),
      ...Object.fromEntries(items.map((p) => [p, "item"])),
    };
  return body;
}

/** Query of `events revenue` (EV-12, EV-106): flags -> GET /events/revenue. */
export function revenueQuery(a: Args, property?: string): Record<string, string> {
  const from = str(a, "--from");
  const to = str(a, "--to");
  if (!from || !to)
    throw usage(
      "bivrotha events revenue --from <iso> --to <iso> [--subject s] [--property id] [--refunds-by purchase|refund] [--kind refund,return] " +
        "[--stream revenue|gmv|fees|...] [--by coupon|offer_id|channel|payment_method|owner|group|stream] [--channel slug] [--group-by channel]",
    );
  const by = str(a, "--refunds-by");
  if (by !== undefined && by !== "purchase" && by !== "refund")
    throw usage("--refunds-by purchase|refund");
  const pairs: [string, string | undefined][] = [
    ["from", from],
    ["to", to],
    ["subject", str(a, "--subject")],
    ["propertyId", str(a, "--property") ?? property],
    ["refundsBy", by],
    ["kind", str(a, "--kind")],
    ["by", str(a, "--by")], // EV-50: owner, group, channel, payment_method, coupon or offer_id; EV-51: stream
    ["stream", str(a, "--stream")], // EV-51: one revenue stream (default revenue)
    ["channel", str(a, "--channel")], // MK-74: one sales channel
    ["groupBy", str(a, "--group-by")], // MK-74: one report per sales channel
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

/** Query of `events gmv` (MK-64, MK-74): flags -> GET /events/gmv, sales volume apart from revenue. */
export function gmvQuery(a: Args, property?: string): Record<string, string> {
  const from = str(a, "--from");
  const to = str(a, "--to");
  if (!from || !to)
    throw usage(
      "bivrotha events gmv --from <iso> --to <iso> [--subject s] [--property id] [--group id] [--channel slug] [--group-by channel]",
    );
  const pairs: [string, string | undefined][] = [
    ["from", from],
    ["to", to],
    ["subject", str(a, "--subject")],
    ["propertyId", str(a, "--property") ?? property],
    ["groupId", str(a, "--group")],
    ["channel", str(a, "--channel")],
    ["groupBy", str(a, "--group-by")],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

const REFUND_USAGE =
  "bivrotha events refund <eventId> | --order-id <id> [--property id] [--amount 12.30] [--currency EUR] [--refund-id key] [--kind refund|cancellation|return|chargeback] [--method original|card|bank|wallet|points|store_credit|gift_card|crypto|other] [--occurred-at iso] [--item id:qty:amount ...] [--reason r]";

const REFUND_METHODS = [
  "original",
  "card",
  "bank",
  "wallet",
  "points",
  "store_credit",
  "gift_card",
  "crypto",
  "other",
];

/**
 * Body of `events refund` (EV-105, EV-106): one of <eventId> or --order-id names the purchase;
 * --item id:qty:amount (qty and amount optional, repeatable) are the lines; without --amount the
 * lines' amounts are summed, or everything the purchase has left is refunded.
 */
export function refundBody(a: Args, property?: string): Record<string, unknown> {
  const eventId = a.pos[2];
  const orderId = str(a, "--order-id");
  if (!eventId === !orderId) throw usage(REFUND_USAGE);
  const kind = str(a, "--kind");
  if (kind !== undefined && !["refund", "cancellation", "return", "chargeback"].includes(kind))
    throw usage("--kind refund|cancellation|return|chargeback");
  const method = str(a, "--method");
  if (method !== undefined && !REFUND_METHODS.includes(method))
    throw usage(`--method ${REFUND_METHODS.join("|")}`);
  const items = (a.all.get("--item") ?? []).map((spec) => {
    const [itemId, qty, amount] = spec.split(":");
    if (
      !itemId ||
      (qty && !/^[0-9]+$/.test(qty)) ||
      (amount && !/^[0-9]+(\.[0-9]+)?$/.test(amount))
    )
      throw usage("--item <id>[:<quantity>[:<amount>]], e.g. --item sku-1:2:4.50");
    return {
      item_id: itemId,
      ...(qty ? { quantity: Number(qty) } : {}),
      ...(amount ? { amount } : {}),
    };
  });
  const amount = str(a, "--amount");
  const currency = str(a, "--currency");
  const at = str(a, "--occurred-at");
  const refundId = str(a, "--refund-id");
  const prop = str(a, "--property") ?? property;
  return {
    ...(eventId ? { eventId } : { orderId }),
    ...(orderId && prop ? { propertyId: prop } : {}),
    ...(amount ? { amount } : {}),
    ...(currency ? { currency: currency.toUpperCase() } : {}),
    ...(refundId ? { refundId } : {}),
    ...(kind ? { kind } : {}),
    ...(method ? { method } : {}),
    ...(at ? { occurredAt: at } : {}),
    ...(items.length ? { items } : {}),
    reason: str(a, "--reason") ?? "",
  };
}

/**
 * Query of `events violations` (EV-62): flags -> GET /schemas/violations, the edge's counts of
 * schema issues by event, field, rule, source and SDK version (--group-by event,path,rule,source,sdkVersion).
 */
export function violationsQuery(a: Args, property?: string): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["propertyId", str(a, "--property") ?? property],
    ["groupBy", str(a, "--group-by")],
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
    ["event", str(a, "--event") ?? str(a, "--name")],
    ["rule", str(a, "--rule")],
    ["source", str(a, "--source")],
    ["outcome", str(a, "--outcome")],
    ["limit", str(a, "--limit")],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

/** Query of `events delete` (EV-10): flags -> DELETE /events selector. */
export function deleteQuery(a: Args, property?: string): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["eventId", str(a, "--event-id")],
    ["subject", str(a, "--subject")],
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
    ["eventName", str(a, "--name")],
    ["source", str(a, "--source")],
    // EV-102: the events of an import run, of an order, of a source key
    ["importId", str(a, "--import-id")],
    ["orderId", str(a, "--order-id")],
    ["sourceId", str(a, "--source-id")],
    ["propertyId", str(a, "--property") ?? property],
    ["dryRun", has(a, "--dry-run") ? "1" : undefined],
    ["confirm", str(a, "--confirm")],
    // OP-72: no 7-day undo copy
    ["permanent", has(a, "--permanent") ? "1" : undefined],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

const purposes = (a: Args) => a.all.get("--purpose") ?? [];

/** Who may cause an event (the edge's actor.kind). */
export const ACTOR_KINDS = ["person", "staff", "system", "automation", "agent"] as const;

/** `--actor-kind k [--actor-id id] [--actor-on-behalf-of who]` as the envelope's actor; undefined without a kind. */
export function actorOf(a: Args): Record<string, string> | undefined {
  const kind = str(a, "--actor-kind");
  const id = str(a, "--actor-id");
  const onBehalfOf = str(a, "--actor-on-behalf-of");
  if (!kind) {
    if (id || onBehalfOf) throw usage("--actor-id and --actor-on-behalf-of need --actor-kind");
    return undefined;
  }
  if (!(ACTOR_KINDS as readonly string[]).includes(kind))
    throw usage(`--actor-kind is one of ${ACTOR_KINDS.join(", ")}`);
  return { kind, ...(id ? { id } : {}), ...(onBehalfOf ? { onBehalfOf } : {}) };
}

/** Query of `events send` (EDGE-4, EV-19): --dry-run validates only, --wait holds for the fate. */
export function sendQuery(a: Args): Record<string, string | number> {
  const timeout = str(a, "--timeout-ms");
  if (timeout && !has(a, "--wait")) throw usage("--timeout-ms goes with --wait");
  return {
    ...(has(a, "--dry-run") ? { dryRun: 1 } : {}),
    ...(has(a, "--wait") ? { wait: "processed", ...(timeout ? { timeoutMs: timeout } : {}) } : {}),
  };
}

/**
 * Parse a batch file: `{"events": [...], "defaults": {...}}` (EV-20), NDJSON whose first line is
 * `{"defaults": {...}}`, or anything parseEventFile reads. `defaults` is passed through untouched.
 */
export function parseBatchFile(text: string): {
  events: Record<string, unknown>[];
  defaults?: Record<string, unknown>;
} {
  const t = text.trim();
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t) as { events?: unknown; defaults?: unknown };
      if (Array.isArray(j.events))
        return {
          events: j.events as Record<string, unknown>[],
          ...(j.defaults && typeof j.defaults === "object"
            ? { defaults: j.defaults as Record<string, unknown> }
            : {}),
        };
    } catch {
      // several lines: NDJSON
    }
  }
  const events = parseEventFile(text);
  const first = events[0];
  if (first && Object.keys(first).length === 1 && typeof first.defaults === "object")
    return { events: events.slice(1), defaults: first.defaults as Record<string, unknown> };
  return { events };
}

export const RECIPIENTS = [
  "partner",
  "children",
  "parents",
  "friends",
  "colleagues",
  "pets",
  "clients",
] as const;

/**
 * `--role r`, `--for-self=false|true`, `--recipient who`, `--wearer id` as the event's context
 * (PF-18, PF-19, PF-20); empty without any of them.
 */
export function eventContextOf(a: Args): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  const role = str(a, "--role");
  if (role) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(role))
      throw usage("--role is a lower-case slug: a-z, 0-9, _, at most 32 characters");
    out.role = role;
  }
  const forSelf = str(a, "--for-self");
  if (forSelf !== undefined) {
    if (forSelf !== "true" && forSelf !== "false") throw usage("--for-self is true or false");
    out.forSelf = forSelf === "true";
  }
  const recipient = str(a, "--recipient");
  if (recipient) {
    if (!(RECIPIENTS as readonly string[]).includes(recipient))
      throw usage(`--recipient is one of ${RECIPIENTS.join(", ")}`);
    out.recipient = recipient;
  }
  const wearer = str(a, "--wearer");
  if (wearer) {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(wearer))
      throw usage("--wearer is an id: a-z, 0-9, _ and -, at most 32 characters");
    out.wearer = wearer;
  }
  return out;
}

/** Parse NDJSON or a JSON array (or {events:[...]}) into raw event objects. */
export function parseEventFile(text: string): Record<string, unknown>[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith("[")) return JSON.parse(t) as Record<string, unknown>[];
  if (t.startsWith("{") && !t.includes("\n")) {
    const j = JSON.parse(t) as { events?: Record<string, unknown>[] };
    return j.events ?? [j as Record<string, unknown>];
  }
  return t
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        throw new CliError(`line ${i + 1}: not JSON`, EXIT.INVALID);
      }
    });
}

/**
 * The sender's sequence number (EV-26): a non-negative whole number, or its decimal string for a
 * value beyond 2^53. Anything else is a usage error. undefined stays undefined (nothing is sent).
 */
export function seqOf(v: unknown): number | string | undefined {
  if (v === undefined) return undefined;
  const s = String(v);
  if (typeof v === "boolean" || !/^\d{1,19}$/.test(s))
    throw new CliError("seq must be a non-negative whole number", EXIT.INVALID);
  return Number.isSafeInteger(Number(s)) ? Number(s) : s;
}

/**
 * Accepts full envelopes or the short form {event|name, properties|attributes, subject?, accountId?,
 * seq?}.
 */
export function toEnvelope(r: Record<string, unknown>, defaults: string[] = []) {
  if (typeof r.eventName === "string" && typeof r.eventId === "string") return r;
  const name = r.eventName ?? r.event ?? r.name;
  if (typeof name !== "string" || !name) throw new CliError("event without a name", EXIT.INVALID);
  const subj = r.subject;
  const attributes = (r.attributes ?? r.properties ?? {}) as Record<string, unknown>;
  const env = envelope(name, attributes, {
    ...(typeof subj === "string" ? { subject: subj } : {}),
    ...(typeof r.accountId === "string" ? { accountId: r.accountId } : {}),
    purposes: Array.isArray(r.purposes) ? (r.purposes as string[]) : defaults,
    ...(typeof r.groupId === "string" && r.groupId ? { groupId: r.groupId } : {}), // MK-3: the group it is about
  });
  if (typeof r.timestamp === "string" || typeof r.occurredAt === "string")
    env.occurredAt = String(r.occurredAt ?? r.timestamp);
  if (subj && typeof subj === "object") (env as { subject: unknown }).subject = subj;
  if (typeof r.eventId === "string") env.eventId = r.eventId; // the source's id, so re-runs dedupe
  const seq = seqOf(r.seq);
  if (seq !== undefined) (env as { seq?: number | string }).seq = seq;
  return env;
}

/** What a send answered that a person should see even when the body is printed as JSON (EV-15, EV-17). */
export function sendNotes(e: Env, r: unknown): void {
  const x = r as { replayed?: boolean; payloadMismatches?: number } | undefined;
  if (x?.replayed)
    e.io.err("replayed: true (every event was already received; nothing new stored)\n");
  if (x?.payloadMismatches)
    e.io.err(
      `warning: ${x.payloadMismatches} duplicate(s) carry a different body than the first one; ` +
        "the first body stays (see payloadMatches in the receipt)\n",
    );
}

/** Parse one SSE stream chunk buffer into complete events; returns [events, rest]. */
export function parseSse(buf: string): [{ id?: string; event?: string; data: string }[], string] {
  const out: { id?: string; event?: string; data: string }[] = [];
  const blocks = buf.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? "";
  for (const b of blocks) {
    const ev: { id?: string; event?: string; data: string } = { data: "" };
    for (const line of b.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const k = i < 0 ? line : line.slice(0, i);
      const v = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (k === "data") ev.data += (ev.data ? "\n" : "") + v;
      else if (k === "id") ev.id = v;
      else if (k === "event") ev.event = v;
    }
    if (ev.data) out.push(ev);
  }
  return [out, rest];
}

/** Filter for `events tail` (name, subject, status), matched against common row shapes. */
export function tailMatch(row: Record<string, unknown>, a: Args): boolean {
  const name = str(a, "--name") ?? str(a, "--event");
  const subject = str(a, "--subject");
  const status = str(a, "--status");
  const source = str(a, "--source");
  const s = row.subject as Record<string, unknown> | string | undefined;
  const subjects = typeof s === "string" ? [s] : Object.values(s ?? {}).map(String);
  if (row.subjectId) subjects.push(String(row.subjectId));
  if (name && ![row.eventName, row.event, row.name].includes(name)) return false;
  if (subject && !subjects.includes(subject)) return false;
  if (status && ![row.status, row.outcome].includes(status)) return false;
  if (source && row.source !== source) return false;
  return true;
}

/** Receipt statuses of an imported row that are not a problem: stored, would be stored, or a re-run. */
const IMPORT_OK = new Set(["accepted", "valid", "test", "duplicate"]);

/**
 * The physical line (1-based) of every row of an NDJSON file, after its {"defaults": ...} line, so a
 * rejected row can be named `file:line`. undefined for a JSON array or {"events": [...]} file,
 * whose rows are named by their position.
 */
export function rowLines(text: string, hasDefaults: boolean): number[] | undefined {
  const t = text.trim();
  if (t.startsWith("[")) return undefined;
  if (t.startsWith("{")) {
    try {
      if (Array.isArray((JSON.parse(t) as { events?: unknown }).events)) return undefined;
    } catch {
      // several lines: NDJSON
    }
  }
  const lines: number[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (l.trim()) lines.push(i + 1);
  });
  return hasDefaults ? lines.slice(1) : lines;
}

/**
 * `--party seller=account:42 --party buyer=account:77` (MK-63): the other people the event is about.
 * The subject is `account:<id>` (accountId), `anon:<id>` or a bare id (the property-scoped id).
 * At most 4, one per role; the edge refuses them from anything but a server credential.
 */
export function partiesOf(
  a: Args,
): { role: string; subject: Record<string, string> }[] | undefined {
  const raw = a.all.get("--party");
  if (!raw?.length) return undefined;
  if (raw.length > 4) throw usage("--party is given at most 4 times");
  const out: { role: string; subject: Record<string, string> }[] = [];
  for (const pair of raw) {
    const at = pair.indexOf("=");
    const role = pair.slice(0, at).trim();
    const who = pair.slice(at + 1).trim();
    if (at < 1 || !/^[a-z][a-z0-9_]{0,31}$/.test(role) || who === "")
      throw usage(
        `--party takes role=subject: ${JSON.stringify(pair)} (a role is a lower-case word; a subject is account:<id>, anon:<id> or an id)`,
      );
    if (out.some((p) => p.role === role)) throw usage(`--party names the role ${role} twice`);
    const m = /^(account|anon):(.+)$/.exec(who);
    const subject =
      m?.[1] === "account"
        ? { accountId: m[2] as string }
        : { propertyIdScoped: m ? (m[2] as string) : who };
    out.push({ role, subject });
  }
  return out;
}

/** `--groups store=981,business=12` as {store: "981", business: "12"}; at most 8 kinds, one id each. */
function groupsOf(a: Args): Record<string, string> | undefined {
  const raw = str(a, "--groups");
  if (raw === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const at = pair.indexOf("=");
    const kind = pair.slice(0, at).trim();
    const id = pair.slice(at + 1).trim();
    if (at < 1 || !/^[a-z][a-z0-9_]{0,31}$/.test(kind) || id === "" || id.length > 256)
      throw usage(
        `--groups takes kind=id pairs: ${JSON.stringify(pair)} (a kind is a lower-case word, an id 1 to 256 characters)`,
      );
    if (kind in out) throw usage(`--groups names the kind ${kind} twice`);
    out[kind] = id;
  }
  if (Object.keys(out).length > 8) throw usage("--groups takes at most 8 kinds");
  return out;
}

export async function events(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 1, `bivrotha events ${EVENT_SUBS}`);
  const c = client(e.ctx(), e.fetch);
  if (sub === "send") {
    const name = need(
      a,
      2,
      "bivrotha events send <name> [--data '{...}'] [--subject s] [--group groupId] [--group-subject groupId] [--groups kind=id,kind=id] [--party role=account:id ...] [--purpose p] [--event-id id] [--dedupe-key k] [--country US [--subdivision CA]] [--gpc] [--actor-kind k [--actor-id id] [--actor-on-behalf-of who]] [--seq n] [--revision n] [--role r] [--for-self true|false] [--recipient who] [--wearer id] [--non-interactive] [--dry-run] [--wait [--timeout-ms n]]",
    );
    const ev = toEnvelope(
      {
        name,
        attributes: readBody(a),
        ...(str(a, "--subject") ? { subject: str(a, "--subject") } : {}),
        ...(str(a, "--group") ? { groupId: str(a, "--group") } : {}),
        ...(str(a, "--event-id") ? { eventId: str(a, "--event-id") } : {}),
        ...(str(a, "--seq") !== undefined ? { seq: str(a, "--seq") } : {}),
      },
      purposes(a),
    );
    // EV-92: the event is about a group and no person (server key): the group is the whole subject
    const groupSubject = str(a, "--group-subject");
    if (groupSubject !== undefined) {
      if (str(a, "--subject") || str(a, "--group"))
        throw usage("--group-subject is the whole subject: leave out --subject and --group");
      (ev as Record<string, unknown>).subject = { groupId: groupSubject };
      delete (ev as Record<string, unknown>).groupId;
    }
    // MK-67: a corrected version of an event already sent under this --event-id; the highest revision wins
    const revision = str(a, "--revision");
    if (revision !== undefined) {
      const n = Number(revision);
      if (!/^\d+$/.test(revision) || n < 1 || n > 4294967295)
        throw usage("--revision is a whole number from 1 to 4294967295");
      if (!str(a, "--event-id")) throw usage("--revision needs --event-id (the event it revises)");
      (ev as Record<string, unknown>).revision = n;
    }
    // EV-18: one fact, one event: a later event with the same key is a duplicate of the first
    const dedupeKey = str(a, "--dedupe-key");
    if (dedupeKey !== undefined) (ev as Record<string, unknown>).dedupeKey = dedupeKey;
    // EV-91: the groups the event is about, one per kind (`--groups store=981,business=12`)
    const groups = groupsOf(a);
    if (groups) (ev as Record<string, unknown>).groups = groups;
    // MK-63: the other people the event is about; without --subject the first party is the event's
    const parties = partiesOf(a);
    if (parties) {
      (ev as Record<string, unknown>).parties = parties;
      if (!str(a, "--subject") && groupSubject === undefined)
        delete (ev as Record<string, unknown>).subject;
    }
    const actor = actorOf(a);
    if (actor) (ev as Record<string, unknown>).actor = actor;
    // MK-22: not the customer acting (a script, a sync); a server key only
    if (has(a, "--non-interactive")) (ev as Record<string, unknown>).interactive = false;
    // CS-3, CS-4: where the person is and their GPC signal, for the region's consent default
    const where = {
      ...(str(a, "--country") ? { country: str(a, "--country") } : {}),
      ...(str(a, "--country") && str(a, "--subdivision")
        ? { subdivision: str(a, "--subdivision") }
        : {}),
      ...(has(a, "--gpc") ? { gpc: true } : {}),
      ...eventContextOf(a),
    };
    if (str(a, "--subdivision") && !str(a, "--country"))
      throw usage("--subdivision needs --country");
    const body = Object.keys(where).length
      ? { ...ev, context: { ...((ev as { context?: object }).context ?? {}), ...where } }
      : ev;
    // EDGE-4 dry run: validate and report, store nothing; EV-19 --wait: answer with the settled fate. The summary goes to stderr (stdout is JSON).
    const dry = has(a, "--dry-run");
    const r = await c.edge("POST", "v1/events", { body, query: sendQuery(a) });
    if (dry) {
      const first = (r as { events?: DryReceipt[] } | undefined)?.events?.[0];
      for (const line of dryRunSummary(first)) e.io.err(`${line}\n`);
    }
    sendNotes(e, r);
    return r;
  }
  if (sub === "id") {
    // EV-18: the id every SDK derives from the same parts, to send the same fact from a shell
    const ns = need(a, 2, "bivrotha events id <namespace> <part...>");
    const parts = a.pos.slice(3);
    try {
      return { eventId: eventIdFrom(ns, ...parts) };
    } catch (err) {
      throw usage(
        `bivrotha events id <namespace> <part...>: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  if (sub === "last") {
    // `events last [n]`: the newest n events (default 10), as `events list --limit n`
    const n = a.pos[2] ?? "10";
    if (!/^\d+$/.test(n) || Number(n) < 1)
      throw usage("bivrotha events last [n]   n is a number of events, 1 or more");
    const flags = new Map(a.flags);
    flags.set("--limit", n);
    return events({ ...e, args: { ...a, pos: ["events", "list"], flags } });
  }
  if (sub === "list") {
    // EV-31: filters, and --all follows the cursor; --ndjson prints one fate per line
    const query = listQuery(a);
    const all = has(a, "--all");
    const ndjson = has(a, "--ndjson");
    const events: Fate[] = [];
    for (;;) {
      const page = (await c.edge("GET", "v1/events", { query })) as {
        events?: Fate[];
        nextCursor?: string | null;
      };
      for (const f of page.events ?? []) {
        if (ndjson) e.io.out(`${JSON.stringify(f)}\n`);
        else events.push(f);
      }
      if (!all || !page.nextCursor) {
        if (!all && page.nextCursor && !ndjson)
          e.io.err(`more events: bivrotha events list --cursor ${page.nextCursor}\n`);
        break;
      }
      query.cursor = page.nextCursor;
    }
    if (ndjson) return EXIT.OK;
    return outputMode(a) === "table" ? events.map(fateRow) : { events };
  }
  if (sub === "counts") {
    // OP-66: reconcile what you sent with what the edge accepted, by status and hour (or day)
    const r = (await c.edge("GET", "v1/events/counts", { query: countsQuery(a) })) as Counts;
    return outputMode(a) === "table" ? (r.buckets ?? []).map(countsRow) : r;
  }
  if (sub === "get") {
    // EV-34: several ids, or --file, go to the bulk route in chunks of 1000
    const file = str(a, "--file");
    const ids = [...a.pos.slice(2), ...(file ? idsFromFile(readFileSync(file, "utf8")) : [])];
    if (!ids.length) throw usage("bivrotha events get <eventId> [<eventId>...] [--file ids.txt]");
    if (ids.length > 1) {
      const out = { events: [] as Fate[], unknown: [] as string[], clientIds: {} };
      for (const part of chunk(ids)) {
        const r = (await c.edge("POST", "v1/events/fates", { body: { ids: part } })) as {
          events?: Fate[];
          unknown?: string[];
          clientIds?: Record<string, string>;
        };
        out.events.push(...(r.events ?? []));
        out.unknown.push(...(r.unknown ?? []));
        Object.assign(out.clientIds, r.clientIds);
      }
      if (outputMode(a) !== "table") return out;
      if (out.unknown.length) e.io.err(`no event for: ${out.unknown.join(", ")}\n`);
      return out.events.map(fateRow);
    }
    const id = ids[0] as string;
    try {
      const r = (await c.edge("GET", `v1/events/${encodeURIComponent(id)}`)) as { event?: Fate };
      return outputMode(a) === "table" && r?.event ? fateRow(r.event) : r;
    } catch (err) {
      if (!(err instanceof CliError) || err.code !== EXIT.NOT_FOUND) throw err;
      // Older edges have no receipts endpoint: look in quarantine and dead letters.
      const j = (await c.mgmt("GET", "events")) as { quarantine?: unknown[]; dlq?: unknown[] };
      const hit = [...(j.quarantine ?? []), ...(j.dlq ?? [])].find((x) =>
        JSON.stringify(x).includes(id),
      );
      if (!hit)
        throw new CliError(
          `event ${id}: no receipt, not quarantined, not dead-lettered`,
          EXIT.NOT_FOUND,
        );
      return hit;
    }
  }
  if (sub === "import-status") return importStatus(e); // EV-Q3: GET /v1/import/status
  if (sub === "held") return heldEvents(e); // EV-37: GET /events (typed list)
  if (sub === "replay") return heldAction(e, "replay"); // EV-37: POST /events/replay
  if (sub === "discard") return heldAction(e, "discard"); // EV-37: POST /events/discard
  if (sub === "sensitivity-check") return sensitivityCheck(e); // MK-51: POST /events/sensitivity-check
  if (sub === "sensitive-terms") return eventSensitiveTerms(e); // MK-51: GET /events/sensitive-terms
  if (sub === "import") {
    const file = need(
      a,
      2,
      "bivrotha events import <file.ndjson|file.json> [--limit 100] [--atomic] [--dry-run] " +
        "[--backfill [--effects all|profile_only|none] [--import-id <label>]] [--from <tool> [--account-ids] [--purpose-column <name>]]\n" +
        "  purposes: a row's own purposes (a purposes list or comma text, or the column --purpose-column names) win over --purpose\n" +
        '  a file {"events": [...], "defaults": {...}} (or NDJSON starting with {"defaults": {...}}) is sent with its defaults untouched; its events are sent as written',
    );
    // --backfill sends to /v1/import: real past times up to 395 days, its own rate limit.
    const backfill = has(a, "--backfill");
    // --effects: what the imported events may trigger (default profile_only: nothing is sent).
    const effects = str(a, "--effects");
    if (effects && !["all", "profile_only", "none"].includes(effects))
      throw usage("bivrotha events import <file> --backfill --effects all|profile_only|none");
    if (effects && !backfill) throw usage("--effects needs --backfill (POST /v1/import)");
    const from = str(a, "--from");
    if (from && !(HISTORY_SOURCES as readonly string[]).includes(from))
      throw usage(`bivrotha events import <file> --from ${HISTORY_SOURCES.join("|")} --backfill`);
    // --import-id labels the run: the edge stamps it on every event as provenance.importId
    const importId = str(a, "--import-id");
    if (importId && !backfill) throw usage("--import-id needs --backfill (POST /v1/import)");
    const dryRun = has(a, "--dry-run");
    const query = {
      ...(has(a, "--atomic") ? { atomic: 1 } : {}),
      ...(effects ? { effects } : {}),
      ...(dryRun ? { dryRun: 1 } : {}),
      ...(importId ? { importId } : {}),
    };
    const failures: Record<string, unknown>[] = [];
    const text = readFileSync(file, "utf8");
    const parsed = parseBatchFile(text);
    const defaults = parsed.defaults;
    const lines = rowLines(text, defaults !== undefined);
    const origin: number[] = []; // the place in the file of every row that is sent
    const raw = parsed.events.flatMap((r, i) => {
      const ev = from
        ? fromHistory(from as HistorySource, r, has(a, "--account-ids"), str(a, "--purpose-column"))
        : r;
      if (typeof ev === "string") {
        failures.push({ row: i + 1, error: ev });
        return [];
      }
      origin.push(i);
      return [ev as unknown as Record<string, unknown>];
    });
    // with defaults the events go as written: the edge fills what they lack from the defaults, where
    // toEnvelope would put its own subject and purposes on each one
    // a backfill sends a row it cannot shape as written: the edge reports it by file line
    const rows = defaults
      ? raw
      : raw.map((r) => {
          try {
            return toEnvelope(r, purposes(a));
          } catch (err) {
            if (backfill) return r;
            throw err;
          }
        });
    const max = backfill ? 1000 : 500;
    const size = Math.min(max, Math.max(1, Number(str(a, "--limit") ?? (backfill ? 1000 : 100))));
    let accepted = 0;
    const counts = { valid: 0, quarantined: 0, duplicate: 0, rejected: 0 };
    const rejectedLines: string[] = []; // `file:line code path`, one per field of every row not taken
    // EV-99: a backfill paces itself on RateLimit-Remaining and waits out a 429's Retry-After
    const paced = importPacer(c, { note: (line) => e.io.err(line) });
    for (let i = 0; i < rows.length; i += size) {
      // --atomic: all or nothing per request; one rejected event is a 400 and nothing is stored.
      const chunkBody = { events: rows.slice(i, i + size), ...(defaults ? { defaults } : {}) };
      const r = (await (backfill
        ? paced(query, chunkBody)
        : c.edge("POST", "v1/batch", { query, body: chunkBody }))) as {
        accepted?: number;
        valid?: number;
        quarantined?: number;
        duplicate?: number;
        rejected?: number;
        events?: {
          index: number;
          status: string;
          reason?: string;
          fields?: { path?: string }[];
        }[];
      };
      accepted += r?.accepted ?? 0;
      for (const k of ["valid", "quarantined", "duplicate", "rejected"] as const)
        counts[k] += r?.[k] ?? 0;
      // The 202 counts rejected events; their receipts say which rows and why.
      for (const ev of r?.events ?? []) {
        const at = origin[i + ev.index] ?? i + ev.index;
        if (ev.status === "rejected")
          failures.push({
            row: (backfill ? at : i + ev.index) + 1,
            ...(backfill && lines ? { line: lines[at] } : {}),
            error: ev.reason,
            fields: ev.fields,
          });
        if (backfill && !IMPORT_OK.has(ev.status)) {
          const where = lines ? `${file}:${lines[at]}` : `${file}[${at}]`;
          const paths = (ev.fields ?? []).map((f) => f.path ?? "").filter(Boolean);
          for (const p of paths.length ? paths : [""])
            rejectedLines.push(`${where} ${ev.reason ?? ev.status} ${p}`.trimEnd());
        }
      }
      if (!has(a, "--quiet", "-q"))
        e.io.err(`sent ${Math.min(i + size, rows.length)}/${rows.length}\n`);
    }
    if (!backfill) return { total: rows.length, accepted, failures };
    // the import path: say what each row that was not taken was, by file line, and exit 2 when any
    // row was rejected so a script can stop
    for (const l of rejectedLines) e.io.err(`${l}\n`);
    const result = {
      total: rows.length,
      accepted,
      ...(dryRun ? { dryRun: true, valid: counts.valid } : {}),
      quarantined: counts.quarantined,
      duplicate: counts.duplicate,
      rejected: counts.rejected,
      failures,
    };
    if (counts.rejected === 0) return result;
    if (!has(a, "--quiet", "-q")) e.io.out(render(result, outputMode(a)));
    return EXIT.USAGE;
  }
  if (sub === "tail") return tail(e);
  if (sub === "delete") return eventsDelete(e, c, deleteQuery); // EV-10, EV-102, EV-103
  if (sub === "exclude") return excludeEvents(e); // MK-104: PATCH /events
  if (sub === "retract") return retractEvents(e); // MK-68: DELETE /v1/events/{id} on the edge
  if (sub === "replace") return replaceEvent(e); // EV-101: PUT /events/{eventId}
  if (sub === "deletions") return eventDeletions(e); // OP-72: GET /events/deletions
  if (sub === "restore") return restoreEvents(e); // OP-72: POST /events/restore
  if (sub === "refund") {
    // EV-103: with a property secret and no management token (or --edge) the edge takes the refund
    if (useEdge(a, c)) {
      const { propertyId: _p, ...body } = refundBody(a);
      return c.edge("POST", "v1/refunds", { body });
    }
    return c.mgmt("POST", "events/refunds", { body: refundBody(a, c.ctx.property) });
  }
  if (sub === "refund-delete") {
    // EV-106: remove a refund recorded by mistake (a refund that came as an event: events delete)
    const id = need(a, 2, "bivrotha events refund-delete <refundId>");
    if (useEdge(a, c)) return c.edge("DELETE", `v1/refunds/${encodeURIComponent(id)}`);
    return c.mgmt("DELETE", `events/refunds/${encodeURIComponent(id)}`);
  }
  if (sub === "refunds") {
    const id = str(a, "--event-id");
    const order = str(a, "--order-id");
    if (useEdge(a, c))
      return c.edge("GET", "v1/refunds", {
        query: { ...(id ? { eventId: id } : {}), ...(order ? { orderId: order } : {}) },
      });
    return c.mgmt("GET", "events/refunds", {
      query: { ...(id ? { eventId: id } : {}), ...(order ? { orderId: order } : {}) },
    });
  }
  if (sub === "revenue") {
    // EV-51: `events revenue streams` lists every revenue stream with the fields that feed it
    if (a.pos[2] === "streams") {
      const property = str(a, "--property") ?? c.ctx.property;
      return c.mgmt("GET", "events/revenue/streams", {
        query: property ? { propertyId: property } : {},
      });
    }
    // EV-12: gross, refunded and net per currency; --subject takes any identifier.
    return c.mgmt("GET", "events/revenue", { query: revenueQuery(a, c.ctx.property) });
  }
  if (sub === "gmv") {
    // MK-64: sales, gross, fees, shipping, cost, refunded and net per currency, never revenue
    return c.mgmt("GET", "events/gmv", { query: gmvQuery(a, c.ctx.property) });
  }
  if (sub === "schema-settings") {
    // EV-4 / EV-5 / CS-59: per event, allowed changes, sensitive fields (attribute -> purposes) and
    // the fields that describe an item (subjectMatter).
    if (a.pos[2] === "set")
      return c.mgmt("PUT", "schemas/settings", { body: schemaSettingsBody(a) });
    const ev = a.pos[2] ?? str(a, "--event");
    return c.mgmt("GET", "schemas/settings", { query: ev ? { event: ev } : {} });
  }
  if (sub === "policy") {
    // EV-5 / EV-13: GET, or PUT with --data/--file (whole document: schemaMode, piiMode, rules).
    const property = str(a, "--property") ?? c.ctx.property;
    if (!property) throw usage("bivrotha events policy [set --data '{...}'] --property <id>");
    const q = { propertyId: property };
    if (a.pos[2] === "set") {
      const body = readBody(a);
      const mode = str(a, "--aspects-mode");
      if (mode !== undefined) {
        if (!["auto", "explicit", "off"].includes(mode))
          throw usage("--aspects-mode auto|explicit|off");
        body.aspectsMode = mode;
      }
      // EV-107: what a fully refunded or cancelled purchase counts for
      const refunded = str(a, "--refunded-purchases");
      if (refunded !== undefined) {
        if (!["count", "exclude"].includes(refunded))
          throw usage("--refunded-purchases count|exclude");
        body.refundedPurchases = refunded;
      }
      const refundsBy = str(a, "--revenue-refunds-by");
      if (refundsBy !== undefined) {
        if (!["purchase", "refund"].includes(refundsBy))
          throw usage("--revenue-refunds-by purchase|refund");
        body.revenueRefundsBy = refundsBy;
      }
      // MK-99: the security lane switch (the lanes of MK-66 go in the --data / --file document)
      const secure = str(a, "--security-lane");
      if (secure !== undefined) {
        if (!["on", "off"].includes(secure)) throw usage("--security-lane on|off");
        body.securityLane = secure === "on";
      }
      // MK-65: whether an external subject's verified contact merges its profiles across scopes
      const crossScope = str(a, "--external-cross-scope-merge");
      if (crossScope !== undefined) {
        if (!["on", "off"].includes(crossScope)) throw usage("--external-cross-scope-merge on|off");
        body.externalSubjects = { crossScopeMerge: crossScope === "on" };
      }
      return c.mgmt("PUT", "events/policy", { query: q, body });
    }
    // EV-68: today's use of every daily budget
    if (a.pos[2] === "usage") return usageRows(await c.mgmt("GET", "events/policy", { query: q }));
    return c.mgmt("GET", "events/policy", { query: q });
  }
  if (sub === "quarantine") {
    // EV-68: put the events held past a daily budget back into the pipeline (they are billed then)
    const property = str(a, "--property") ?? c.ctx.property;
    if (a.pos[2] !== "release" || !property)
      throw usage(
        "bivrotha events quarantine release --property <id> [--name <event>] [--from <iso>] [--to <iso>] [--limit n] [--dry-run]",
      );
    return c.mgmt("POST", "events/quarantine/release", {
      query: { propertyId: property },
      body: releaseBody(a),
    });
  }
  if (sub === "violations") {
    // EV-62: who sends bad events (the output's rows are the groups, busiest first)
    return c.mgmt("GET", "schemas/violations", { query: violationsQuery(a, c.ctx.property) });
  }
  if (sub === "traces") {
    // DASH-2: the live debugger's trace rows.
    const property = str(a, "--property") ?? c.ctx.property;
    const subject = str(a, "--subject");
    const since = str(a, "--since");
    const eventId = str(a, "--event");
    const requestId = str(a, "--request");
    return c.mgmt("GET", "debug/traces", {
      query: {
        ...(property ? { propertyId: property } : {}),
        ...(subject ? { subject } : {}),
        ...(since ? { since } : {}),
        ...(eventId ? { eventId } : {}),
        ...(requestId ? { requestId } : {}),
        limit: str(a, "--limit") ?? "100",
      },
    });
  }
  if (sub === "explain") return explain(e, c);
  if (sub === "record") return record(e, c);
  throw usage(`bivrotha events ${EVENT_SUBS}`);
}

/** The `--since` of `events record`: `7d`, `12h`, `30m`, `2w` back from now, or an RFC 3339 time. */
export function sinceTime(v: string, now = Date.now()): string {
  const m = /^(\d+)([mhdw])$/.exec(v);
  if (m) {
    const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as "m"];
    return new Date(now - Number(m[1]) * unit).toISOString();
  }
  if (Number.isNaN(Date.parse(v)))
    throw usage("--since takes a duration such as 7d, 12h or 30m, or an RFC 3339 time");
  return new Date(v).toISOString();
}

interface Explanation {
  eventId: string;
  verdict: string;
  stage: string;
  outcome: string;
  reason: string | null;
  message: string;
  fix: { cli?: string } | null;
  stages: { stage: string; outcome: string; at: string }[];
  traceUrl?: string;
}

/** `events explain <eventId>`: the dropping stage, the reason and the next step (DX-95). */
async function explain(e: Env, c: ReturnType<typeof client>): Promise<unknown> {
  const id = need(e.args, 2, "bivrotha events explain <eventId>");
  const x = (await c.mgmt("GET", "debug/explain", { query: { eventId: id } })) as Explanation;
  if (outputMode(e.args) !== "table") return x;
  const lines = [
    `${x.eventId}: ${x.verdict}`,
    `stage: ${x.stage} (${x.outcome})`,
    ...(x.reason ? [`reason: ${x.reason}`] : []),
    x.message,
    ...x.stages.map((s) => `  ${s.at}  ${s.stage}: ${s.outcome}`),
    ...(x.traceUrl ? [`trace: ${x.traceUrl}`] : []),
  ];
  const next = nextStep(x);
  e.io.out(`${lines.join("\n")}\n${next ? `${next}\n` : ""}`);
  return undefined;
}

/**
 * `events record --subject <id> --out fixtures.json [--since 7d] [--limit 100] [--no-scrub]`:
 * writes a recorded fixture (DX-96). The server scrubs it; --no-scrub asks for the real ids and
 * values and needs the data.export permission.
 */
async function record(e: Env, c: ReturnType<typeof client>): Promise<unknown> {
  const a = e.args;
  const usageText =
    "bivrotha events record --subject <id> --out fixtures.json [--property p] [--since 7d] " +
    "[--limit 100] [--no-scrub]";
  const subject = str(a, "--subject");
  const out = str(a, "--out");
  if (!subject || !out) throw usage(usageText);
  const property = str(a, "--property") ?? c.ctx.property;
  if (!property) throw usage(`${usageText} (a property: --property or a profile that names one)`);
  const since = str(a, "--since");
  const scrub = !has(a, "--no-scrub");
  const fixture = (await c.mgmt("GET", "debug/fixture", {
    query: {
      propertyId: property,
      subject,
      ...(since ? { since: sinceTime(since) } : {}),
      limit: str(a, "--limit") ?? "100",
      ...(scrub ? {} : { scrub: "0" }),
    },
  })) as { events?: unknown[] };
  writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`);
  return { out, events: fixture.events?.length ?? 0, scrubbed: scrub };
}

/** Live stream: the debugger feed (events/tail) when the server has it, else the delivery log. */
async function tail(e: Env): Promise<number> {
  const c = client(e.ctx(), e.fetch);
  const ctx = c.ctx;
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const mode = outputMode(e.args);
  let first = true;
  const source = str(e.args, "--source");
  const follow = str(e.args, "--follow");
  const q =
    `orgId=${encodeURIComponent(ctx.org ?? "")}` +
    (ctx.property ? `&propertyId=${encodeURIComponent(ctx.property)}` : "") +
    (source ? `&source=${encodeURIComponent(source)}` : "") +
    (follow ? `&follow=${encodeURIComponent(follow)}` : "");
  const headers = { authorization: `Bearer ${ctx.token}`, accept: "text/event-stream" };
  let r = await c.fetch(`${ctx.apiUrl}/api/v1/events/tail?${q}`, { headers });
  if (r.status === 404 || r.status === 405)
    r = await c.fetch(`${ctx.apiUrl}/api/v1/observability/tail?${q}`, { headers });
  if (!r.ok)
    throw new CliError(
      `tail: HTTP ${r.status}`,
      r.status === 401 || r.status === 403 ? EXIT.AUTH : EXIT.ERROR,
    );
  const body = r.body as
    | { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } }
    | undefined;
  if (!body) throw new CliError("tail: no stream body");
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  e.io.err(
    follow
      ? `following ${follow} across identities; Ctrl-C to stop\n`
      : `tailing ${ctx.org ?? "(no org)"}; Ctrl-C to stop\n`,
  );
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return EXIT.OK;
    buf += dec.decode(value, { stream: true });
    // `: following <id>`: the stream added an id a linking event tied to the person (DX-95)
    for (const m of buf.matchAll(/^: following (\S+)$/gm)) e.io.err(`following ${m[1]}\n`);
    const [evs, rest] = parseSse(buf);
    buf = rest;
    for (const ev of evs) {
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!tailMatch(row, e.args)) continue;
      if (mode !== "table") {
        e.io.out(streamLine(row, mode, first));
        first = false;
      } else
        e.io.out(
          `${String(row.at ?? row.occurredAt ?? row.createdAt ?? new Date().toISOString())}  ${String(row.status ?? row.outcome ?? "-").padEnd(11)} ${String(row.eventName ?? row.event ?? row.name ?? "-").padEnd(24)} ${String(row.reason ?? row.error ?? "")}\n`,
        );
    }
  }
}

export const command: Command = { names: ["events"], run: events };
