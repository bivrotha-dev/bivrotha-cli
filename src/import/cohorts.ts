import { eventSlug } from "./vendors.ts";

/**
 * Cohorts of other analytics tools, translated to audiences (IN-66). A rule built of property
 * filters and "did event N times in D days" becomes a rule audience (config as code, `bivrotha
 * apply`); anything else (funnels, sequences, behavioural formulas, anything this adapter does not
 * read) becomes a static audience filled from the cohort's member export, and is listed in the report
 * with the reason. A fail-safe by construction: a shape the adapter does not know is never guessed at.
 * Vendor field names live only in this adapter.
 */
export const COHORT_TOOLS = ["segment", "rudderstack", "amplitude", "mixpanel", "posthog"] as const;
export type CohortTool = (typeof COHORT_TOOLS)[number];

type Obj = Record<string, unknown>;

/** The neutral rule a cohort definition is read into. */
export type Rule =
  | { all: Rule[] }
  | { any: Rule[] }
  | { not: Rule }
  | { event: string; op: Cmp; count: number; days: number }
  | { trait: string; op: TraitOp; value?: unknown }
  | { unmapped: string };

type Cmp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
type TraitOp = Cmp | "contains" | "exists" | "not_exists" | "in" | "not_in" | "starts_with";

const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const first = (o: Obj, ...ks: string[]) => {
  for (const k of ks) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
};

const CMP: Record<string, Cmp> = {
  ">=": "gte",
  ">": "gt",
  "<=": "lte",
  "<": "lt",
  "=": "eq",
  "==": "eq",
  "!=": "ne",
  gte: "gte",
  gt: "gt",
  lte: "lte",
  lt: "lt",
  eq: "eq",
  ne: "ne",
  neq: "ne",
  "greater than or equal": "gte",
  "greater than": "gt",
  "less than or equal": "lte",
  "less than": "lt",
  "at least": "gte",
  "at most": "lte",
  exactly: "eq",
  equals: "eq",
};

const UNIT_DAYS: Record<string, number> = {
  day: 1,
  days: 1,
  d: 1,
  week: 7,
  weeks: 7,
  w: 7,
  month: 30,
  months: 30,
  m: 30,
  year: 365,
  years: 365,
};

/** A window of `n` units in whole days (hours and minutes round up to a day), at most 366. */
function days(n: unknown, unit: unknown): number | undefined {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return undefined;
  const u = String(unit ?? "day").toLowerCase();
  const per = UNIT_DAYS[u] ?? (u.startsWith("hour") || u.startsWith("minute") ? 1 / 24 : undefined);
  if (per === undefined) return undefined;
  return Math.min(366, Math.max(1, Math.ceil(v * per)));
}

/** Reads one comparison operator text (a tool's own wording) as a trait operator, or undefined. */
function traitOp(raw: unknown, many: boolean): { op: TraitOp; negate?: boolean } | undefined {
  const s = String(raw ?? "")
    .toLowerCase()
    .replace(/_/g, " ")
    .trim();
  switch (s) {
    case "is":
    case "=":
    case "==":
    case "eq":
    case "exact":
    case "equals":
    case "is equal to":
      return { op: many ? "in" : "eq" };
    case "is not":
    case "!=":
    case "ne":
    case "neq":
    case "is not equal to":
    case "not equal":
    case "is not exact":
      return { op: many ? "not_in" : "ne" };
    case "contains":
    case "icontains":
    case "includes":
      return { op: "contains" };
    case "does not contain":
    case "not icontains":
    case "not contains":
    case "not contain":
      return { op: "contains", negate: true };
    case "starts with":
      return { op: "starts_with" };
    case "greater than":
    case ">":
    case "gt":
      return { op: "gt" };
    case "greater than or equal":
    case ">=":
    case "gte":
      return { op: "gte" };
    case "less than":
    case "<":
    case "lt":
      return { op: "lt" };
    case "less than or equal":
    case "<=":
    case "lte":
      return { op: "lte" };
    case "is set":
    case "set":
    case "exists":
    case "is set true":
      return { op: "exists" };
    case "is not set":
    case "not set":
    case "not exists":
    case "is not set true":
      return { op: "not_exists" };
    case "in":
      return { op: "in" };
    case "not in":
      return { op: "not_in" };
  }
  return undefined;
}

function traitRule(path: unknown, rawOp: unknown, value: unknown): Rule {
  const p = text(path);
  if (!p) return { unmapped: "a property filter without a property name" };
  const many = Array.isArray(value) && value.length > 1;
  const o = traitOp(rawOp, many);
  if (!o) return { unmapped: `property operator "${String(rawOp)}" on ${p}` };
  const v = Array.isArray(value) && !many ? value[0] : value;
  const r: Rule =
    o.op === "exists" || o.op === "not_exists"
      ? { trait: p, op: o.op }
      : { trait: p, op: o.op, value: v };
  return o.negate ? { not: r } : r;
}

function eventRule(name: unknown, rawOp: unknown, count: unknown, daysN: number | undefined): Rule {
  const e = text(name);
  if (!e) return { unmapped: "an event filter without an event name" };
  const op = CMP[String(rawOp ?? ">=").toLowerCase()];
  const n = Number(count ?? 1);
  if (!op || !Number.isFinite(n) || n < 0)
    return { unmapped: `event count comparison "${String(rawOp)}" ${String(count)} on ${e}` };
  return { event: e, op, count: Math.floor(n), days: daysN ?? 366 };
}

/** Groups of a rule list: `all`/`any` of the children, a single child as itself. */
const group = (kind: "all" | "any", kids: Rule[]): Rule =>
  kids.length === 1 ? (kids[0] as Rule) : kind === "all" ? { all: kids } : { any: kids };

/** A tree node of the Amplitude / Mixpanel / Segment style: `children` with and/or, `not`, event and property leaves. */
function genericNode(n: Obj): Rule {
  const kind = String(first(n, "type", "operator", "op", "bool") ?? "").toLowerCase();
  const kids = arr(first(n, "children", "conditions", "values", "filters", "rules"));
  if (["and", "all"].includes(kind) && kids.length)
    return group(
      "all",
      kids.map((k) => genericNode(obj(k))),
    );
  if (["or", "any"].includes(kind) && kids.length)
    return group(
      "any",
      kids.map((k) => genericNode(obj(k))),
    );
  if (kind === "not" || kind === "none") {
    const inner = first(n, "child", "condition", "filter") ?? kids[0];
    return inner ? { not: genericNode(obj(inner)) } : { unmapped: "an empty not" };
  }
  if (
    [
      "funnel",
      "sequence",
      "retention",
      "formula",
      "lifecycle",
      "stopped",
      "restarted",
      "first_time",
    ].some((w) => kind.includes(w))
  )
    return { unmapped: `a ${kind} rule` };
  const ev =
    first(n, "event_type", "event", "event_name", "eventName") ??
    (kind === "event" ? n.name : undefined);
  const evName = typeof ev === "object" ? first(obj(ev), "name", "event") : ev;
  if (evName !== undefined && !n.prop && !n.property && !n.trait) {
    const win = obj(n.window ?? n.within);
    const d =
      days(
        first(n, "interval", "window_days", "days", "time_value"),
        first(n, "interval_unit", "time_interval", "unit"),
      ) ??
      days(
        first(win, "value", "n", "days", "count"),
        first(win, "unit") ?? (win.days ? "day" : undefined),
      );
    return eventRule(
      evName,
      first(n, "op", "operator", "comparison"),
      first(n, "value", "operand", "count"),
      d,
    );
  }
  const prop = first(n, "prop", "property", "path", "trait", "key");
  if (prop !== undefined) {
    const v = first(n, "values", "value", "operand");
    return traitRule(prop, first(n, "op", "operator", "comparison"), v);
  }
  return {
    unmapped: `an unknown rule shape (${Object.keys(n).slice(0, 4).join(", ") || "empty"})`,
  };
}

/** PostHog's `filters.properties`: groups {type: AND|OR, values}, leaves {key, type, operator, value, ...}. */
function posthogNode(n: Obj): Rule {
  const t = String(n.type ?? "").toUpperCase();
  if ((t === "AND" || t === "OR") && Array.isArray(n.values))
    return group(
      t === "AND" ? "all" : "any",
      n.values.map((k) => posthogNode(obj(k))),
    );
  if (n.type === "cohort") return { unmapped: `a cohort of cohorts (${String(n.value)})` };
  if (n.type === "behavioral") {
    const how = String(n.value ?? "");
    const d = days(n.time_value, n.time_interval);
    if (how === "performed_event") return eventRule(n.key, "gte", 1, d);
    if (how === "performed_event_multiple")
      return eventRule(n.key, n.operator ?? "gte", n.operator_value ?? 1, d);
    if (how === "performed_event_first_time")
      return { unmapped: `first time performing ${String(n.key)}` };
    if (
      how === "stopped_performing_event" ||
      how === "restarted_performing_event" ||
      how === "performed_event_sequence" ||
      how === "performed_event_regularly"
    )
      return { unmapped: `${how.replace(/_/g, " ")} on ${String(n.key)}` };
    return { unmapped: `behavioural filter "${how}"` };
  }
  if (n.type === "person" || n.type === "event" || n.type === undefined) {
    const raw = String(n.operator ?? "exact");
    return traitRule(
      n.key,
      raw === "is_set" ? "is set" : raw === "is_not" ? "is not" : raw,
      n.value,
    );
  }
  return { unmapped: `filter type "${String(n.type)}"` };
}

/** The reasons a rule cannot be a rule audience. */
export function unmappedOf(r: Rule): string[] {
  if ("unmapped" in r) return [r.unmapped];
  if ("all" in r) return r.all.flatMap(unmappedOf);
  if ("any" in r) return r.any.flatMap(unmappedOf);
  if ("not" in r) return unmappedOf(r.not);
  return [];
}

/** The audience definition node of a rule (call only when unmappedOf is empty). */
export function toNode(r: Rule): Obj {
  if ("all" in r) return { op: "and", children: r.all.map(toNode) };
  if ("any" in r) return { op: "or", children: r.any.map(toNode) };
  if ("not" in r) return { op: "not", child: toNode(r.not) };
  if ("event" in r)
    return {
      op: "leaf",
      predicate: { type: "event", name: r.event, op: r.op, count: r.count, window_days: r.days },
    };
  if ("trait" in r)
    return {
      op: "leaf",
      predicate: {
        type: "trait",
        path: r.trait,
        op: r.op,
        ...(r.op === "exists" || r.op === "not_exists" ? {} : { value: r.value }),
      },
    };
  throw new Error("an unmapped rule has no node");
}

/** A cohort of an export: its name, whether the tool says it is a list, and the rule as read. */
export interface Cohort {
  id: string;
  name: string;
  description?: string;
  isStatic: boolean;
  rule?: Rule;
  /** Why it is not a rule audience (set when it is static). */
  reasons: string[];
}

function definitionOf(tool: CohortTool, c: Obj): { rule?: Rule; isStatic: boolean } {
  const staticFlag =
    c.is_static === true ||
    c.static === true ||
    c.type === "static" ||
    c.cohort_type === "static" ||
    c.cohortType === "static";
  if (staticFlag) return { isStatic: true };
  if (tool === "posthog") {
    const f = obj(c.filters);
    const props = obj(f.properties);
    if (Object.keys(props).length) return { rule: posthogNode(props), isStatic: false };
    return { isStatic: false };
  }
  const def = first(
    c,
    "definition",
    "cohort_definition",
    "rules",
    "selector",
    "conditions",
    "filter",
  );
  if (def === undefined) return { isStatic: false };
  const d = obj(def);
  const inner = first(d, "cohort_definition", "selector", "definition") ?? d;
  return { rule: genericNode(obj(inner)), isStatic: false };
}

/** Cohorts of an export: a list, or an object holding one (cohorts, results, audiences, data). */
export function readCohorts(tool: CohortTool, json: unknown): Cohort[] {
  const j = obj(json);
  const list = Array.isArray(json)
    ? json
    : arr(first(j, "cohorts", "results", "audiences", "data"));
  return list.map((raw, i) => {
    const c = obj(raw);
    const name = text(first(c, "name", "title", "label")) ?? `cohort-${i + 1}`;
    const id = String(first(c, "id", "cohort_id", "key") ?? name);
    const description = text(first(c, "description", "desc"));
    const { rule, isStatic } = definitionOf(tool, c);
    const reasons = isStatic
      ? ["the tool keeps it as a list of people"]
      : !rule
        ? ["the export carries no definition"]
        : unmappedOf(rule);
    return {
      id,
      name,
      ...(description ? { description } : {}),
      isStatic,
      ...(rule ? { rule } : {}),
      reasons,
    };
  });
}

export interface CohortAudience {
  name: string;
  /** The cohort's id and name in the tool, to match its members. */
  cohortId: string;
  cohortName: string;
  entry: Obj;
  /** True for a list: its people come from the member export. */
  list: boolean;
}

export interface CohortReport {
  audiences: CohortAudience[];
  /** `cohort: why` for every cohort that became a list. */
  unmapped: string[];
  rule: number;
  list: number;
}

/** A unique audience name from a cohort's: lower case words joined by hyphens, at most 64 characters. */
export function audienceName(name: string, taken: Set<string>): string {
  const base = eventSlug(name).replace(/_/g, "-").slice(0, 60) || "cohort";
  let n = base;
  for (let i = 2; taken.has(n); i++) n = `${base}-${i}`;
  taken.add(n);
  return n;
}

export function importCohorts(
  tool: CohortTool,
  json: unknown,
  purpose = "analytics",
): CohortReport {
  const taken = new Set<string>();
  const report: CohortReport = { audiences: [], unmapped: [], rule: 0, list: 0 };
  for (const c of readCohorts(tool, json)) {
    const name = audienceName(c.name, taken);
    const base = {
      name,
      ...(c.description ? { description: c.description.slice(0, 500) } : {}),
      purpose,
    };
    if (!c.isStatic && c.rule && !c.reasons.length) {
      report.rule++;
      report.audiences.push({
        name,
        cohortId: c.id,
        cohortName: c.name,
        list: false,
        entry: { ...base, definition: { version: 2, root: toNode(c.rule) } },
      });
    } else {
      report.list++;
      report.unmapped.push(
        `${c.name}: ${[...new Set(c.reasons)].join("; ")}; imported as a static audience`,
      );
      report.audiences.push({
        name,
        cohortId: c.id,
        cohortName: c.name,
        list: true,
        entry: { ...base, kind: "static" },
      });
    }
  }
  return report;
}

/**
 * The member export: rows naming a cohort and a person. Neutral keys cohort|cohort_id|cohort_name and
 * id|user_id|distinct_id|subject|email, as NDJSON / JSON array / an object {cohort id: [ids]} / CSV rows.
 */
export function readMembers(rows: Obj[] | Obj): Map<string, string[]> {
  const by = new Map<string, string[]>();
  const add = (k: string, v: unknown) => {
    const id = typeof v === "number" ? String(v) : text(v);
    if (!id) return;
    by.set(k, [...(by.get(k) ?? []), id]);
  };
  if (!Array.isArray(rows)) {
    for (const [k, v] of Object.entries(rows)) for (const id of arr(v)) add(k, id);
    return by;
  }
  for (const r of rows) {
    const k = text(first(r, "cohort_id", "cohort", "cohort_name", "cohortId", "audience"));
    const who = first(r, "subject", "distinct_id", "user_id", "userId", "id", "email");
    if (k) add(k, who);
  }
  return by;
}

/** The members CSV of one list: the header `subject`, one person per line (a value with a comma or quote is quoted). */
export function membersCsv(ids: string[]): string {
  const q = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return `${["subject", ...[...new Set(ids)].map(q)].join("\n")}\n`;
}
