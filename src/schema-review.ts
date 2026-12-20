import { bumpSatisfies, type Change, diffSchemas, parseSemver, type Schema } from "./schema.ts";

// DX-106: the tracking-plan review of a pull request. Pure functions: the command loads the two
// schema directories, the call sites and (with a token) the impact, and prints `renderReview`.

/** The sticky comment's first line; the action finds its comment by it. */
export const REVIEW_MARKER = "<!-- bivrotha-schema-review -->";

export type FieldChange = { field: string; change: "removed" | "type_changed" | "added" };

interface Node {
  type?: string;
  properties?: Record<string, Node>;
  items?: Node;
}

/** Field level changes from `a` to `b` as dot paths (`items.price`): removed, retyped, added. */
export function fieldChanges(a: Node | undefined, b: Node | undefined, path = ""): FieldChange[] {
  const out: FieldChange[] = [];
  const pa = (a?.type === "array" ? a.items : a)?.properties ?? {};
  const pb = (b?.type === "array" ? b.items : b)?.properties ?? {};
  for (const [k, v] of Object.entries(pa)) {
    const p = path ? `${path}.${k}` : k;
    const w = pb[k];
    if (!w) out.push({ field: p, change: "removed" });
    else {
      if (v.type !== w.type) out.push({ field: p, change: "type_changed" });
      out.push(...fieldChanges(v, w, p));
    }
  }
  for (const k of Object.keys(pb))
    if (!(k in pa)) out.push({ field: path ? `${path}.${k}` : k, change: "added" });
  return out;
}

export interface EventReview {
  event: string;
  status: "added" | "removed" | "changed";
  /** What the change needs: none, minor (additive) or major (breaking). */
  level: Change;
  base?: string;
  head?: string;
  /** The declared `x-version` allows the change. */
  ok: boolean;
  reasons: string[];
  fields: FieldChange[];
  /** The lowest version that would satisfy the change, when it does not. */
  needs?: string;
}

const DEFAULT_VERSION = "1.0.0";

/** The lowest version a change of `level` needs after `prev`. */
function nextFor(prev: string, level: Change): string | undefined {
  const p = parseSemver(prev);
  if (!p) return undefined;
  if (level === "major") return `${p[0] + 1}.0.0`;
  if (level === "minor") return `${p[0]}.${p[1] + 1}.0`;
  return undefined;
}

/** Added, removed and changed events between two sets of schemas, by event name. */
export function reviewSchemas(base: Schema[], head: Schema[]): EventReview[] {
  const b = new Map(base.map((s) => [s.title ?? "", s]));
  const h = new Map(head.map((s) => [s.title ?? "", s]));
  const out: EventReview[] = [];
  for (const name of [...new Set([...b.keys(), ...h.keys()])].sort()) {
    const o = b.get(name);
    const n = h.get(name);
    if (!o && n)
      out.push({
        event: name,
        status: "added",
        level: "none",
        head: n["x-version"] ?? DEFAULT_VERSION,
        ok: true,
        reasons: [],
        fields: fieldChanges(undefined, n),
      });
    else if (o && !n)
      out.push({
        event: name,
        status: "removed",
        level: "major",
        base: o["x-version"] ?? DEFAULT_VERSION,
        ok: false,
        reasons: ["major: the schema was removed (old versions must stay readable)"],
        fields: [],
      });
    else if (o && n) {
      const { level, reasons } = diffSchemas(o, n);
      const fields = fieldChanges(o, n);
      const [bv, hv] = [o["x-version"] ?? DEFAULT_VERSION, n["x-version"] ?? DEFAULT_VERSION];
      if (level === "none" && !fields.length && bv === hv) continue;
      const ok = bumpSatisfies(bv, hv, level);
      const needs = ok ? undefined : nextFor(bv, level);
      out.push({
        event: name,
        status: "changed",
        level,
        base: bv,
        head: hv,
        ok,
        reasons,
        fields,
        ...(needs ? { needs } : {}),
      });
    }
  }
  return out;
}

/** `breaking` fails the check; `major` is a breaking change with its major bump; then `minor`, `none`. */
export type Verdict = "breaking" | "major" | "minor" | "none";
export function verdictOf(rs: EventReview[]): Verdict {
  if (rs.some((r) => !r.ok)) return "breaking";
  if (rs.some((r) => r.level === "major")) return "major";
  return rs.some((r) => r.level === "minor" || r.status === "added") ? "minor" : "none";
}

type ImpactChange = { event: string; field?: string; change: "removed" | "type_changed" };

/** The changes to ask POST /schemas/impact about: what removing or retyping could break. */
export function impactChanges(rs: EventReview[]): ImpactChange[] {
  return rs.flatMap<ImpactChange>((r) =>
    r.status === "removed"
      ? [{ event: r.event, change: "removed" as const }]
      : r.fields.flatMap((f) =>
          f.change === "added" ? [] : [{ event: r.event, field: f.field, change: f.change }],
        ),
  );
}

export interface CallSite {
  event: string;
  file: string;
  line: number;
}

/** One item of the POST /schemas/impact answer. */
export interface ImpactItem {
  event: string;
  field: string | null;
  change: string;
  references: Record<string, { id: string; name: string; path?: string; where?: string }[]>;
}

/** Dashboard page of each kind of dependent. */
const PAGES: Record<string, [label: string, page: string]> = {
  audiences: ["audience", "audiences"],
  journeys: ["journey", "journeys"],
  destinations: ["destination", "integrations"],
  computedTraits: ["computed trait", "audiences"],
  transformations: ["transformation", "transformations"],
  flags: ["flag", "personalisation"],
  experiments: ["experiment", "personalisation"],
};

export interface ReviewInput {
  reviews: EventReview[];
  /** Tracked calls found under --src; absent when no --src was given. */
  sites?: CallSite[] | undefined;
  /** The impact answer; absent without a token and org. */
  impact?: ImpactItem[] | undefined;
  /** Why the impact is missing although it was asked for. */
  impactError?: string | undefined;
  /** The dashboard's URL, for links. */
  dashboard: string;
}

const tick = (s: string) => `\`${s.replace(/`/g, "'")}\``;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function fieldsText(r: EventReview): string {
  if (r.status === "removed") return "event removed";
  if (r.status === "added")
    return r.fields.length ? `new event, ${plural(r.fields.length, "field")}` : "new event";
  const by = (c: FieldChange["change"]) =>
    r.fields.filter((f) => f.change === c).map((f) => tick(f.field));
  return (
    [
      by("removed").length && `removed ${by("removed").join(", ")}`,
      by("type_changed").length && `type changed ${by("type_changed").join(", ")}`,
      by("added").length && `added ${by("added").join(", ")}`,
    ]
      .filter(Boolean)
      .join("; ") || "no field changes"
  );
}

/** The one pull request comment: verdict, table, call sites, dependents and the failing rule. */
export function renderReview(i: ReviewInput): string {
  const v = verdictOf(i.reviews);
  const bad = i.reviews.filter((r) => !r.ok);
  const lines: string[] = [REVIEW_MARKER, `### Tracking plan review: ${v}`, ""];
  if (!i.reviews.length) {
    lines.push("No event schema changed.");
    return `${lines.join("\n")}\n`;
  }
  const summary = [
    `${plural(i.reviews.length, "event")} changed`,
    bad.length ? `${bad.length} breaking without the version bump it needs` : "",
  ].filter(Boolean);
  lines.push(`${summary.join(", ")}.`, "");
  lines.push("| Event | Version | Verdict | Fields |", "|---|---|---|---|");
  for (const r of i.reviews) {
    const ver =
      r.status === "added"
        ? (r.head ?? "")
        : r.status === "removed"
          ? (r.base ?? "")
          : `${r.base} -> ${r.head}`;
    const verdict = !r.ok
      ? "breaking"
      : r.level === "major"
        ? "major"
        : r.level === "minor" || r.status === "added"
          ? "minor"
          : "none";
    lines.push(`| ${tick(r.event)} | ${ver} | ${verdict} | ${fieldsText(r)} |`);
  }
  lines.push("");

  if (i.sites) {
    for (const r of i.reviews.filter((x) => x.status !== "added")) {
      const sites = i.sites.filter((s) => s.event === r.event);
      if (!sites.length) continue;
      lines.push(
        `<details><summary>Call sites of ${tick(r.event)} (${sites.length})</summary>`,
        "",
        ...sites.map((s) => `- ${tick(`${s.file}:${s.line}`)}`),
        "",
        "</details>",
        "",
      );
    }
  }

  if (i.impactError)
    lines.push(`Dependents could not be checked: ${i.impactError.replace(/\s+/g, " ")}`, "");
  for (const it of i.impact ?? []) {
    const refs = Object.entries(it.references).flatMap(([k, list]) =>
      list.map((x) => ({ k, ...x })),
    );
    if (!refs.length) continue;
    const what = it.field ? `${it.event}.${it.field}` : it.event;
    lines.push(
      `<details><summary>Dependents of ${tick(what)} (${refs.length})</summary>`,
      "",
      ...refs.map((x) => {
        const [label, page] = PAGES[x.k] ?? [x.k, ""];
        const where = x.path ? ` at ${tick(x.path)}` : x.where ? ` (${x.where})` : "";
        return `- ${label} [${x.name}](${i.dashboard.replace(/\/+$/, "")}/${page})${where}`;
      }),
      "",
      "</details>",
      "",
    );
  }

  if (bad.length) {
    lines.push("---");
    for (const r of bad)
      lines.push(
        r.status === "removed"
          ? `Failing rule: ${tick(r.event)} was removed; old versions must stay readable, so keep the schema file.`
          : `Failing rule: ${tick(r.event)} has a ${r.level} change (${r.reasons.map((x) => x.replace(/^(major|minor): /, "")).join("; ")}) and needs a version of ${r.needs ?? "a higher level"} or higher in \`x-version\`, but the head declares ${r.head}.`,
      );
  }
  return `${lines.join("\n")}\n`;
}
