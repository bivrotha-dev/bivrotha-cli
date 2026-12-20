import { isoTime, purposeList, stableId } from "./history.ts";
import { parseCsv } from "./vendors.ts";

/**
 * People exports from other analytics tools, converted to what Bivrotha stores (IN-66): the person's
 * traits as an identify event (sent through an import run, the backfill lane), the tool's own id
 * as an external id mapping (PUT /identity/external, namespace = the tool), and merge pairs for
 * POST /identity/alias. Vendor field names live only in this adapter.
 */
export const PEOPLE_TOOLS = ["segment", "rudderstack", "amplitude", "mixpanel", "posthog"] as const;
export type PeopleTool = (typeof PEOPLE_TOOLS)[number];

type Obj = Record<string, unknown>;

/** One exported person, in the neutral shape. */
export interface Person {
  /** The tool's own id for the person: the external id and, as the subject, the id events carry. */
  externalId: string;
  /** More ids of the same person in the tool (a merged person has several): mapped to the same subject. */
  aliases: string[];
  traits: Obj;
  /** When the tool last saw the person: the identify event's time (now when absent). */
  seenAt?: string;
  /** This row's own purposes, from its `purposes` field or the --purpose-column column. */
  purposes?: string[];
}

export interface Skipped {
  row: number;
  why: string;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const asId = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : str(v));
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};

/** Rows of a people export: NDJSON, a JSON array, an object holding the list (results, users, persons, data), or CSV. */
export function readRows(text: string): Obj[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith("[")) return JSON.parse(t) as Obj[];
  if (t.startsWith("{")) {
    const lines = t.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 1 || !isWrapper(t))
      return lines.map((l, i) => {
        try {
          return JSON.parse(l) as Obj;
        } catch {
          throw new Error(`line ${i + 1} is not JSON`);
        }
      });
    const j = JSON.parse(t) as Obj;
    for (const k of ["results", "users", "persons", "people", "profiles", "data"])
      if (Array.isArray(j[k])) return j[k] as Obj[];
    return [j];
  }
  return parseCsv(t);
}

const isWrapper = (t: string) => {
  try {
    const j = JSON.parse(t) as Obj;
    return ["results", "users", "persons", "people", "profiles", "data"].some((k) =>
      Array.isArray(j[k]),
    );
  } catch {
    return false;
  }
};

/** Traits: JSON values only, no nulls, none of the tool's internals (`$`-prefixed, `mp_`, bracketed). */
function clean(p: Obj, map: Record<string, string> = {}, drop: string[] = []): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(p)) {
    if (v === null || v === undefined || v === "") continue;
    const mapped = map[k];
    if (mapped) {
      out[mapped] = v;
      continue;
    }
    if (k.startsWith("$") || k.startsWith("mp_") || k.startsWith("[") || drop.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

const RESERVED_MAP: Record<string, string> = {
  $email: "email",
  $phone: "phone",
  $name: "name",
  $first_name: "first_name",
  $last_name: "last_name",
  $city: "city",
  $region: "region",
  $country_code: "country",
  $created: "created_at",
};

/**
 * One exported row as a person, or the reason it cannot be imported. `purposeColumn` names a column
 * (or trait) holding the row's own purposes; it is removed from the traits.
 */
export function fromPerson(tool: PeopleTool, row: Obj, purposeColumn?: string): Person | string {
  let externalId: string | undefined;
  let aliases: string[] = [];
  let traits: Obj = {};
  let seen: unknown;
  let source: Obj = row;
  if (tool === "mixpanel") {
    const props = obj(row.$properties ?? row.properties);
    source = { ...row, ...props };
    externalId = asId(row.$distinct_id ?? row.distinct_id ?? props.$distinct_id);
    traits = clean(props, RESERVED_MAP, ["$last_seen", "$distinct_id"]);
    seen = props.$last_seen ?? row.$last_seen;
  } else if (tool === "amplitude") {
    const props = obj(row.user_properties ?? row.userProperties);
    externalId = asId(row.user_id) ?? asId(row.amplitude_id) ?? asId(row.device_id);
    traits = clean(props, {}, []);
    for (const k of ["country", "city", "region", "language"])
      if (str(row[k]) && traits[k] === undefined) traits[k] = row[k];
    seen = row.last_seen ?? row.last_used ?? row.lastSeen;
    source = { ...row, ...props };
  } else if (tool === "posthog") {
    const props = obj(row.properties);
    const ids = (Array.isArray(row.distinct_ids) ? row.distinct_ids : [row.distinct_id])
      .map(asId)
      .filter((x): x is string => !!x);
    externalId = ids[0];
    aliases = ids.slice(1);
    traits = clean(props, { $email: "email", $name: "name", $phone: "phone" });
    seen = row.last_seen ?? row.last_seen_at ?? row.created_at;
    source = { ...row, ...props };
  } else {
    // segment and rudderstack: an identify-shaped record or a profile with traits
    const t = obj(row.traits ?? row.properties ?? row.context_traits);
    externalId =
      asId(row.userId ?? row.user_id ?? row.id) ?? asId(row.anonymousId ?? row.anonymous_id);
    traits = clean(t);
    if (str(row.email) && traits.email === undefined) traits.email = row.email;
    seen = row.timestamp ?? row.receivedAt ?? row.received_at ?? row.lastSeen ?? row.last_seen;
    source = { ...row, ...t };
  }
  if (!externalId) return "no id for the person";
  let purposes = purposeList(row.purposes ?? source.purposes);
  if (purposeColumn) {
    const own = purposeList(source[purposeColumn]);
    if (own) purposes = own;
    delete traits[purposeColumn];
  }
  delete traits.purposes;
  if (!Object.keys(traits).length) return "no traits";
  const at = isoTime(seen);
  return {
    externalId,
    aliases,
    traits,
    ...(at ? { seenAt: at } : {}),
    ...(purposes ? { purposes } : {}),
  };
}

export interface PeopleOptions {
  /** The tool's ids are your user ids: the events and mappings are about `account:<id>`. */
  accountIds: boolean;
  /** Purposes for every row that has none of its own. Empty: such a row is skipped. */
  purposes: string[];
  now?: Date;
}

export interface Mapping {
  namespace: string;
  externalId: string;
  subject: string;
  verified: boolean;
}

export interface PeoplePlan {
  /** The identify events, one per person, as envelopes for the import run. */
  events: Obj[];
  mappings: Mapping[];
  skipped: Skipped[];
  /** People whose last-seen time was older than the backfill window and was stamped at its edge. */
  clamped: number;
}

/** The backfill window of POST /v1/import is 395 days; stamp a day inside it. */
const WINDOW_DAYS = 394;

export function planPeople(
  tool: PeopleTool,
  rows: Obj[],
  o: PeopleOptions & { namespace: string; purposeColumn?: string },
): PeoplePlan {
  const now = o.now ?? new Date();
  const oldest = now.getTime() - WINDOW_DAYS * 86_400_000;
  const plan: PeoplePlan = { events: [], mappings: [], skipped: [], clamped: 0 };
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const p = fromPerson(tool, row, o.purposeColumn);
    if (typeof p === "string") {
      plan.skipped.push({ row: i + 1, why: p });
      return;
    }
    const purposes = p.purposes ?? o.purposes;
    if (!purposes.length) {
      plan.skipped.push({
        row: i + 1,
        why: "no purposes: pass --purpose or give the row a purposes column",
      });
      return;
    }
    if (seen.has(p.externalId)) {
      plan.skipped.push({ row: i + 1, why: `${p.externalId} is already in the file` });
      return;
    }
    seen.add(p.externalId);
    let at = p.seenAt ? Date.parse(p.seenAt) : now.getTime();
    if (at > now.getTime()) at = now.getTime();
    if (at < oldest) {
      at = oldest;
      plan.clamped++;
    }
    const occurredAt = new Date(at).toISOString();
    const subject = o.accountIds ? `account:${p.externalId}` : p.externalId;
    plan.events.push({
      eventId: stableId(`people:${tool}`, `${p.externalId}\0${occurredAt}`),
      eventName: "identify",
      occurredAt,
      subject: {
        propertyIdScoped: p.externalId,
        ...(o.accountIds ? { accountId: p.externalId } : {}),
      },
      purposes,
      attributes: p.traits,
    });
    for (const id of [p.externalId, ...p.aliases])
      plan.mappings.push({ namespace: o.namespace, externalId: id, subject, verified: true });
  });
  return plan;
}

/** One identity merge: an anonymous id that belongs to an account. */
export interface Merge {
  anonymousId: string;
  accountId: string;
}

/**
 * One exported row as a merge pair, or why not. Each tool's own shape: an alias call (previous id,
 * user id), a merge event listing the two ids, a person with several ids, an id mapping row.
 */
export function fromMerge(tool: PeopleTool, row: Obj): Merge | string {
  let a: string | undefined;
  let b: string | undefined;
  if (tool === "segment" || tool === "rudderstack") {
    a = asId(row.previousId ?? row.previous_id);
    b = asId(row.userId ?? row.user_id);
  } else if (tool === "mixpanel") {
    const ids = obj(row.properties).$distinct_ids ?? row.$distinct_ids ?? row.distinct_ids;
    const l = Array.isArray(ids) ? ids.map(asId).filter((x): x is string => !!x) : [];
    // a device id ($device:...) is the anonymous side
    const dev = l.find((x) => x.startsWith("$device:"));
    a = dev ?? l[0];
    b = l.find((x) => x !== a);
  } else if (tool === "amplitude") {
    a = asId(row.device_id ?? row.deviceId);
    b = asId(row.user_id ?? row.userId);
  } else {
    // a person with several ids: the first is the account when it is not a generated uuid
    const l = (Array.isArray(row.distinct_ids) ? row.distinct_ids : [])
      .map(asId)
      .filter((x): x is string => !!x);
    const uuid = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    b = l.find((x) => !uuid.test(x));
    a = l.find((x) => x !== b);
  }
  if (!a || !b) return "needs an anonymous id and a user id";
  if (a === b) return "both ids are the same";
  return { anonymousId: a, accountId: b };
}
