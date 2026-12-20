import { importPlan, type Schema } from "../schema.ts";

/** Event-list importers (CLI-13). Each returns registry schemas plus a `where: why` list of what did not convert. */
export interface Imported {
  schemas: Schema[];
  unmapped: string[];
}

export const VENDORS = [
  "segment",
  "rudderstack",
  "amplitude",
  "mixpanel",
  "posthog",
  "ga4",
] as const;
export type Vendor = (typeof VENDORS)[number];

export const eventSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF. Returns rows of header-keyed records (lower-cased keys). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  const keys = (head ?? []).map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

const TYPE: Record<string, NonNullable<Schema["type"]>> = {
  string: "string",
  str: "string",
  text: "string",
  datetime: "string",
  date: "string",
  enum: "string",
  integer: "integer",
  int: "integer",
  number: "number",
  numeric: "number",
  float: "number",
  boolean: "boolean",
  bool: "boolean",
  array: "array",
  list: "array",
};

const pick = (r: Record<string, string>, ...ks: string[]) => {
  for (const k of ks) if (r[k]) return r[k];
  return "";
};

function build(
  byEvent: Map<string, { desc?: string; props: Map<string, Schema>; req: Set<string> }>,
): Schema[] {
  return [...byEvent.entries()].map(([name, e]) => ({
    type: "object" as const,
    title: eventSlug(name),
    ...(e.desc ? { description: e.desc } : {}),
    properties: Object.fromEntries(e.props),
    required: [...e.req].filter((r) => e.props.has(r)),
  }));
}

/** Amplitude Data "Export CSV" of the tracking plan: one row per event property. */
export function importAmplitude(csv: string): Imported {
  const byEvent = new Map<
    string,
    { desc?: string; props: Map<string, Schema>; req: Set<string> }
  >();
  const unmapped: string[] = [];
  for (const r of parseCsv(csv)) {
    const ev = pick(r, "object name", "event type", "event name", "event");
    if (!ev) continue;
    const e: { desc?: string; props: Map<string, Schema>; req: Set<string> } = byEvent.get(ev) ?? {
      props: new Map(),
      req: new Set(),
    };
    byEvent.set(ev, e);
    const d = pick(r, "object description", "event description");
    if (d) e.desc = d;
    const p = pick(r, "event property name", "property name", "property");
    if (!p) continue;
    const raw = pick(r, "property value type", "property type", "type").toLowerCase();
    const t = TYPE[raw] ?? (raw ? undefined : "string");
    if (!t || t === "array") {
      unmapped.push(`${ev}.${p}: type "${raw}" not modeled`);
      continue;
    }
    const isArr = /^(true|yes|1)$/i.test(pick(r, "property is array"));
    e.props.set(p, isArr ? { type: "array", items: { type: t } } : { type: t });
    if (/^(true|yes|1|required)$/i.test(pick(r, "property required", "required"))) e.req.add(p);
  }
  return { schemas: build(byEvent), unmapped };
}

/** Mixpanel Lexicon schemas export: {entries|results|schemas: [{entityType, name, schemaJson}]}. */
export function importMixpanel(json: unknown): Imported {
  const j = json as Record<string, unknown>;
  const list = (j.entries ?? j.results ?? j.schemas ?? (Array.isArray(json) ? json : [])) as Record<
    string,
    unknown
  >[];
  const unmapped: string[] = [];
  const events = list
    .filter((x) => (x.entityType ?? "event") === "event")
    .map((x) => {
      const sj = (x.schemaJson ?? {}) as Record<string, unknown>;
      return {
        name: x.name,
        description: sj.description ?? x.description,
        rules: { properties: { properties: sj } },
      };
    });
  for (const x of list)
    if ((x.entityType ?? "event") !== "event")
      unmapped.push(`${String(x.name)}: ${String(x.entityType)} entities not modeled`);
  const r = importPlan({ events });
  return { schemas: r.schemas, unmapped: [...unmapped, ...r.unmapped] };
}

/** PostHog event definitions (`/api/projects/:id/event_definitions`): names only, properties open. */
export function importPostHog(json: unknown): Imported {
  const j = json as { results?: Record<string, unknown>[] };
  const list = j.results ?? (Array.isArray(json) ? (json as Record<string, unknown>[]) : []);
  const unmapped: string[] = [];
  const schemas: Schema[] = [];
  for (const x of list) {
    const name = String(x.name ?? "");
    // $pageview etc. are PostHog internals; Bivrotha has its own page_view.
    if (!name || name.startsWith("$")) {
      unmapped.push(`${name || "?"}: PostHog built-in event skipped`);
      continue;
    }
    schemas.push({
      type: "object",
      title: eventSlug(name),
      ...(x.description ? { description: String(x.description) } : {}),
      properties: {},
      required: [],
    });
  }
  return { schemas, unmapped };
}

/** GA4: the Events report CSV ("Event name" column) or a JSON list of names / {name, parameters}. */
export function importGa4(text: string): Imported {
  const unmapped: string[] = [];
  const t = text.trim();
  const auto = new Set([
    "first_visit",
    "session_start",
    "user_engagement",
    "page_view",
    "scroll",
    "click",
    "view_search_results",
    "file_download",
    "form_start",
    "form_submit",
    "video_start",
    "video_progress",
    "video_complete",
  ]);
  let items: { name: string; parameters?: Record<string, string> }[];
  if (t.startsWith("[") || t.startsWith("{")) {
    const j = JSON.parse(t) as unknown;
    const arr = (Array.isArray(j) ? j : ((j as { events?: unknown[] }).events ?? [])) as unknown[];
    items = arr.map((x) =>
      typeof x === "string"
        ? { name: x }
        : (x as { name: string; parameters?: Record<string, string> }),
    );
  } else {
    // GA4 exports start with "#" comment lines before the header.
    items = parseCsv(
      t
        .split(/\r?\n/)
        .filter((l) => !l.startsWith("#"))
        .join("\n"),
    ).map((r) => ({ name: pick(r, "event name", "event_name", "name") }));
  }
  const schemas: Schema[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it?.name || seen.has(it.name)) continue;
    seen.add(it.name);
    if (auto.has(it.name))
      unmapped.push(`${it.name}: GA4 automatic event; map it to the standard vocabulary instead`);
    const props: Record<string, Schema> = {};
    for (const [k, v] of Object.entries(it.parameters ?? {})) {
      const ty = TYPE[String(v).toLowerCase()];
      if (ty && ty !== "array") props[k] = { type: ty };
      else unmapped.push(`${it.name}.${k}: type "${v}" not modeled`);
    }
    schemas.push({ type: "object", title: eventSlug(it.name), properties: props, required: [] });
  }
  return { schemas, unmapped };
}

/** Dispatch by vendor. Segment and RudderStack share the tracking-plan shape. */
export function importVendor(vendor: Vendor, text: string): Imported {
  switch (vendor) {
    case "segment":
    case "rudderstack":
      return importPlan(JSON.parse(text));
    case "amplitude":
      return importAmplitude(text);
    case "mixpanel":
      return importMixpanel(JSON.parse(text));
    case "posthog":
      return importPostHog(JSON.parse(text));
    case "ga4":
      return importGa4(text);
  }
}

/**
 * The column names of each tool's native "daily event counts" export, for `bivrotha migrate compare
 * --counts <file> --from <tool>` (IN-64). They are added to the neutral names (event, day, count,
 * uniques). Each docs/migrate/<tool>.md names the one export that produces these columns.
 */
export const COUNT_COLUMNS: Record<
  Vendor,
  Partial<Record<"event" | "day" | "count" | "uniques", string[]>>
> = {
  segment: { event: ["event name"], day: ["date", "timestamp"], count: ["events", "track events"] },
  rudderstack: {
    event: ["event name"],
    day: ["date", "timestamp"],
    count: ["events", "event count"],
  },
  amplitude: {
    event: ["event type"],
    day: ["date", "time"],
    count: ["totals", "event totals"],
    uniques: ["active users", "unique users"],
  },
  mixpanel: {
    event: ["event"],
    day: ["date", "time"],
    count: ["total events", "total"],
    uniques: ["unique users", "uniques"],
  },
  posthog: {
    event: ["event"],
    day: ["day", "date", "timestamp"],
    count: ["total count", "count"],
    uniques: ["unique persons", "dau"],
  },
  ga4: { event: ["event name"], day: ["date"], count: ["event count"], uniques: ["total users"] },
};
