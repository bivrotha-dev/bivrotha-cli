/**
 * Experiment metrics and guardrails (AJ-78, AJ-81) for the config file: the JSON Schema pieces the
 * `experiments` and `flags` kinds share, and the checks the API makes (same wording), so a bad
 * file fails before the plan. Files starting with "_" are not kinds.
 */

const filterSchema = {
  type: "object",
  required: ["dim", "op"],
  additionalProperties: false,
  properties: {
    dim: {
      type: "string",
      description: "attr.<key> or an event dimension (country, currency, ...)",
    },
    op: { enum: ["eq", "neq", "in", "contains", "exists", "gt", "lt"] },
    value: {},
  },
};

const whereSchema = { type: "array", maxItems: 10, items: filterSchema };

/** One experiment metric: what is measured per exposed person. */
export const metricSchema = {
  type: "object",
  required: ["event"],
  additionalProperties: false,
  description:
    "AJ-78: kind conversion (default), count, sum (valueAttr), retention (retention.fromDay/toDay) or funnel (after).",
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_.-]{0,63}$" },
    event: { type: "string", minLength: 1, maxLength: 200 },
    where: whereSchema,
    kind: { enum: ["conversion", "count", "sum", "retention", "funnel"], default: "conversion" },
    valueAttr: {
      type: "string",
      description: "kind sum: `revenue` (needs a where on currency) or `attr.<key>`.",
    },
    value_attr: { type: "string", description: "Deprecated alias of valueAttr." },
    windowSecs: { type: "integer", minimum: 60, maximum: 7776000 },
    window_secs: { type: "integer", description: "Deprecated alias of windowSecs." },
    retention: {
      type: "object",
      required: ["fromDay", "toDay"],
      additionalProperties: false,
      properties: {
        fromDay: { type: "integer", minimum: 0, maximum: 365 },
        toDay: { type: "integer", minimum: 1, maximum: 365 },
      },
    },
    after: {
      type: "object",
      required: ["event"],
      additionalProperties: false,
      properties: { event: { type: "string", minLength: 1 }, where: whereSchema },
    },
  },
};

const PER = ["exposure", "item", "item_day"];

/**
 * An experiment's metric, one shape for both kinds (MK-37, AJ-78): a subject experiment uses the
 * AJ-78 fields (name is the key); an item experiment {name, event, per} or a ready-made name.
 */
export const experimentMetricSchema = {
  type: "object",
  additionalProperties: false,
  description:
    "Subject experiment: kind conversion (default), count, sum (valueAttr), retention (retention.fromDay/toDay) or funnel (after). Item experiment: {name, event, per}, per is exposure, item or item_day.",
  properties: {
    ...metricSchema.properties,
    name: {
      type: "string",
      minLength: 1,
      description: "Item: the ready-made name or the name of the metric. Subject: the key.",
    },
    event: { type: "string", minLength: 1, maxLength: 200 },
    per: { type: "string", enum: PER, description: "Unit item only." },
  },
};

/** A guardrail: a metric that must not fall (drop) or grow (rise) by more than a limit. */
export const guardrailProperties = {
  event: { type: "string", minLength: 1 },
  metric: metricSchema,
  direction: { enum: ["drop", "rise"], default: "drop" },
  max_drop_pct: { type: "number", exclusiveMinimum: 0, maximum: 100 },
  max_change_pct: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
  min_exposed: { type: "integer", minimum: 50, maximum: 1000000, default: 200 },
};

type Row = Record<string, unknown>;
const KINDS = ["conversion", "count", "sum", "retention", "funnel"];
const KEY = /^[a-z][a-z0-9_.-]{0,63}$/;

const keyOf = (event: string) => {
  const s = event
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "_")
    .slice(0, 64);
  return KEY.test(s) ? s : `m_${s}`.slice(0, 64);
};

/** The checks of validateMetric (app/src/domain/personalisation/metrics.ts); null when fine. */
export function metricError(m: Row, what: string): string | null {
  if (typeof m.event !== "string" || !m.event) return `${what}: needs an event`;
  const kind = (m.kind as string | undefined) ?? "conversion";
  if (!KINDS.includes(kind)) return `${what}: kind must be one of ${KINDS.join(", ")}`;
  const key = (m.key as string | undefined) ?? keyOf(m.event);
  if (!KEY.test(key)) return `${what}: key must match ${KEY}`;
  const where = (m.where as Row[] | undefined) ?? [];
  if (where.length > 10) return `${what}: at most 10 filters`;
  const attr = (m.valueAttr ?? m.value_attr) as string | undefined;
  const win = (m.windowSecs ?? m.window_secs) as number | undefined;
  if (win !== undefined && !(Number.isInteger(win) && win >= 60 && win <= 7776000))
    return `${what}: windowSecs must be a whole number from 60 to 7776000`;
  if (attr !== undefined && kind !== "sum") return `${what}: valueAttr only applies to kind sum`;
  if (kind === "sum") {
    if (!attr || !(attr === "revenue" || /^attr\.[\w.$-]{1,64}$/.test(attr)))
      return `${what}: a sum needs valueAttr "revenue" or "attr.<key>"`;
    if (attr === "revenue" && !where.some((w) => w.dim === "currency" && w.op === "eq"))
      return `${what}: sum of revenue needs a where on currency`;
  }
  if (kind === "retention") {
    const r = m.retention as Row | undefined;
    if (!r) return `${what}: retention needs retention {fromDay, toDay}`;
    const [from, to] = [r.fromDay as number, r.toDay as number];
    if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= 365 && from < to))
      return `${what}: retention needs 0 <= fromDay < toDay <= 365`;
  } else if (m.retention) return `${what}: retention only applies to kind retention`;
  if (kind === "funnel") {
    if (!(m.after as Row | undefined)?.event) return `${what}: a funnel needs after {event}`;
  } else if (m.after) return `${what}: after only applies to kind funnel`;
  return null;
}

/** The checks of validateGuardrails (same module); null when fine. */
export function guardrailsError(gs: unknown, what = "guardrails"): string | null {
  if (!Array.isArray(gs) || gs.length > 10) return `${what}: a list of at most 10`;
  const seen = new Set<string>();
  for (const g of gs as Row[]) {
    const metric = g?.metric as Row | undefined;
    const event = (metric?.event ?? g?.event) as string | undefined;
    if (typeof event !== "string" || !event) return `${what}: each needs an event`;
    if (metric && g.event !== undefined && g.event !== metric.event)
      return `${what}: ${event}: event and metric.event differ`;
    if (metric) {
      if (metric.kind === "funnel")
        return `${what}: ${event}: a guardrail metric cannot be a funnel`;
      const err = metricError(metric, `${what}: ${event}`);
      if (err) return err;
    }
    const rise = g.direction === "rise";
    if (g.direction !== undefined && g.direction !== "drop" && !rise)
      return `${what}: ${event}: direction must be drop or rise`;
    const limit = rise ? 10000 : 100;
    // camelCase is canonical (API-7); the snake_case names stay accepted.
    const [maxChange, maxDrop] = [
      g.maxChangePct ?? g.max_change_pct,
      g.maxDropPct ?? g.max_drop_pct,
    ];
    const p = rise ? maxChange : (maxDrop ?? maxChange);
    if (rise && maxDrop !== undefined)
      return `${what}: ${event}: max_drop_pct only applies to direction drop; use max_change_pct`;
    if (!(typeof p === "number" && p > 0 && p <= limit))
      return `${what}: ${event}: ${rise ? "max_change_pct" : "max_drop_pct"} must be above 0 and at most ${limit}`;
    const min = g.minExposed ?? g.min_exposed;
    if (
      min !== undefined &&
      !(Number.isInteger(min) && (min as number) >= 50 && (min as number) <= 1000000)
    )
      return `${what}: ${event}: min_exposed must be a whole number from 50 to 1000000`;
    const id = `${(metric?.key as string | undefined) ?? keyOf(event)}\u0000${rise ? "rise" : "drop"}`;
    if (seen.has(id)) return `${what}: duplicate event "${event}"`;
    seen.add(id);
  }
  return null;
}

const without = (o: Row, ...keys: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/**
 * One canonical form of a metric, so the plan compares what the file says with what the API
 * returns: a plain conversion is its event name; otherwise only the parts that differ from the
 * defaults are kept, with the camelCase names. Strings and objects both go in.
 */
export function canonMetric(m: unknown): unknown {
  if (typeof m === "string") return m;
  if (!m || typeof m !== "object") return m;
  const r = m as Row;
  const event = String(r.event);
  const key = r.key ?? r.name;
  const valueAttr = r.valueAttr ?? r.value_attr;
  const windowSecs = r.windowSecs ?? r.window_secs;
  const where = (r.where as Row[] | undefined) ?? [];
  const after = r.after as Row | undefined;
  const out: Row = {
    event,
    ...(key !== undefined && key !== keyOf(event) ? { key } : {}),
    ...(r.kind !== undefined && r.kind !== "conversion" ? { kind: r.kind } : {}),
    ...(where.length ? { where } : {}),
    ...(valueAttr !== undefined ? { valueAttr } : {}),
    ...(windowSecs !== undefined ? { windowSecs } : {}),
    ...(r.retention ? { retention: r.retention } : {}),
    ...(after
      ? {
          after: {
            event: after.event,
            ...((after.where as Row[] | undefined)?.length ? { where: after.where } : {}),
          },
        }
      : {}),
  };
  return Object.keys(out).length === 1 ? event : out;
}

/** One canonical guardrail: snake_case limits, `direction` only for a rise, a metric only when it is not the plain conversion. */
export function canonGuardrail(g: Row): Row {
  const metric = g.metric === undefined ? undefined : canonMetric(g.metric);
  const rise = g.direction === "rise";
  const event = (g.metric as Row | undefined)?.event ?? g.event;
  const min = g.min_exposed ?? g.minExposed;
  return {
    event,
    ...(typeof metric === "object" ? { metric } : {}),
    ...(rise ? { direction: "rise" } : {}),
    ...(rise
      ? { max_change_pct: g.max_change_pct ?? g.maxChangePct }
      : { max_drop_pct: g.max_drop_pct ?? g.maxDropPct ?? g.max_change_pct ?? g.maxChangePct }),
    ...(min !== undefined ? { min_exposed: min } : {}),
  };
}

/** An experiment as the plan compares it: desired file item or live API row alike. */
export function canonExperiment(r: Row): Row {
  const out: Row = { ...r };
  // An item experiment (MK-37) keeps its {event, per} metrics as sent; only a subject one is canonical.
  if (r.unit === "item") return without(out, "primaryMetricSpec", "secondaryMetrics");
  // A live row carries the full primary metric as primaryMetricSpec.
  const spec = r.primaryMetricSpec;
  if (spec !== undefined) out.primaryMetric = canonMetric(spec);
  else if (r.primaryMetric !== undefined) out.primaryMetric = canonMetric(r.primaryMetric);
  // `metrics` and `secondaryMetrics` are one list.
  const more = r.secondaryMetrics ?? r.metrics;
  if (Array.isArray(more)) out.secondaryMetrics = more.map(canonMetric);
  delete out.metrics;
  if (Array.isArray(r.guardrails)) out.guardrails = (r.guardrails as Row[]).map(canonGuardrail);
  return without(out, "primaryMetricSpec");
}
