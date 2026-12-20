import { createHash } from "node:crypto";

/**
 * Historical event exports from other analytics tools, converted to the short event form that
 * `bivrotha events import --backfill` sends to POST /v1/import (DOC-7). Vendor field names live
 * only in this adapter.
 */
export const HISTORY_SOURCES = [
  "mixpanel",
  "posthog",
  "amplitude",
  "segment",
  "rudderstack",
] as const;
export type HistorySource = (typeof HISTORY_SOURCES)[number];

type Obj = Record<string, unknown>;
export interface ShortEvent {
  event: string;
  properties: Obj;
  occurredAt: string;
  subject?: string;
  accountId?: string;
  eventId?: string;
  /** The row's own purposes (IN-66): they win over --purpose. */
  purposes?: string[];
}

const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** A stable UUID (version 5 layout) from a source's dedupe id, so a re-run does not duplicate. */
export function stableId(source: string, id: string): string {
  const h = createHash("sha1").update(`${source}\0${id}`).digest("hex");
  const v = ((Number.parseInt(h[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const part = (a: number, b: number) => h.slice(a, b);
  return `${part(0, 8)}-${part(8, 12)}-5${part(13, 16)}-${v}${part(17, 20)}-${part(20, 32)}`;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
/** Drops the tool's own reserved properties (`$…`, `mp_…`) and the fields mapped elsewhere. */
const userProps = (p: unknown, drop: string[] = []): Obj =>
  Object.fromEntries(
    Object.entries((p ?? {}) as Obj).filter(
      ([k]) => !k.startsWith("$") && !k.startsWith("mp_") && !drop.includes(k),
    ),
  );
const id = (source: string, raw: unknown) => {
  const s = str(raw);
  return s ? (UUID.test(s) ? s : stableId(source, s)) : undefined;
};

/** Seconds or milliseconds since the epoch, or an ISO / "YYYY-MM-DD HH:MM:SS" UTC time. */
export function isoTime(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v))
    return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const s = str(v);
  if (!s) return undefined;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

/** A purposes value: a list, or a comma / semicolon separated text. undefined when it names none. */
export function purposeList(v: unknown): string[] | undefined {
  const l = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : undefined;
  const out = l?.map((x) => String(x).trim()).filter(Boolean);
  return out?.length ? out : undefined;
}

/**
 * One exported row as a short event, or a reason it cannot be imported. `accountIds`: the tool's
 * distinct id is your user id (identified users), so it becomes `accountId`, not the anonymous id.
 */
export function fromHistory(
  source: HistorySource,
  row: Obj,
  accountIds = false,
  purposeColumn?: string,
): ShortEvent | string {
  let e: { [K in keyof ShortEvent]?: ShortEvent[K] | undefined } & {
    distinct?: string | undefined;
  };
  if (source === "mixpanel") {
    const p = (row.properties ?? {}) as Obj;
    e = {
      event: str(row.event),
      occurredAt: isoTime(p.time),
      distinct: str(p.distinct_id),
      accountId: str(p.$user_id),
      eventId: id(source, p.$insert_id),
      properties: userProps(p, ["time", "distinct_id", "token"]),
    };
  } else if (source === "posthog") {
    e = {
      event: str(row.event),
      occurredAt: isoTime(row.timestamp),
      distinct: str(row.distinct_id),
      eventId: id(source, row.uuid),
      properties: userProps(row.properties),
    };
  } else if (source === "segment" || source === "rudderstack") {
    // the common analytics spec: {type, event, userId, anonymousId, timestamp, messageId, properties}
    const type = str(row.type) ?? "track";
    const kind =
      type === "page"
        ? "page_view"
        : type === "screen"
          ? "screen_view"
          : type === "track"
            ? str(row.event)
            : undefined;
    if (!kind)
      return `a ${type} row is not an event: only track, page and screen rows are imported`;
    e = {
      event: kind,
      occurredAt: isoTime(
        row.timestamp ??
          row.originalTimestamp ??
          row.original_timestamp ??
          row.sentAt ??
          row.sent_at,
      ),
      subject: str(row.anonymousId ?? row.anonymous_id),
      accountId: str(row.userId ?? row.user_id),
      eventId: id(source, row.messageId ?? row.message_id),
      properties: userProps(row.properties),
    };
  } else {
    e = {
      event: str(row.event_type),
      occurredAt: isoTime(row.event_time),
      subject: str(row.device_id),
      accountId: str(row.user_id),
      eventId: id(source, row.uuid ?? row.insert_id),
      properties: userProps(row.event_properties),
    };
  }
  if (!e.event) return "no event name";
  if (!e.occurredAt) return "no event time";
  if (e.distinct) {
    if (accountIds) e.accountId ??= e.distinct;
    else e.subject = e.distinct;
  }
  if (!e.subject && !e.accountId) return "no subject";
  const { distinct: _d, ...out } = e;
  // IN-66: the row's own purposes (a purposes field, or the column --purpose-column names)
  const rowProps = obj(
    source === "mixpanel" ? row.properties : (row.properties ?? row.event_properties),
  );
  const own =
    purposeList(row.purposes) ??
    (purposeColumn ? purposeList(rowProps[purposeColumn] ?? row[purposeColumn]) : undefined);
  if (purposeColumn) delete out.properties?.[purposeColumn];
  if (own) out.purposes = own;
  return Object.fromEntries(
    Object.entries(out).filter(([, v]) => v !== undefined),
  ) as unknown as ShortEvent;
}
