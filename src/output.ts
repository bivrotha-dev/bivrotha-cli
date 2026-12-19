import { type Args, CliError, EXIT, has, str } from "./args.ts";

export type Mode = "table" | "json" | "yaml" | "csv";

/** --json is shorthand for --output json (CLI-10). Non-terminals default to table too: scripts should ask for json. */
export function outputMode(a: Args): Mode {
  if (has(a, "--json")) return "json";
  const o = str(a, "--output") ?? str(a, "-o") ?? "table";
  if (o === "table" || o === "json" || o === "yaml" || o === "csv") return o;
  throw new CliError(`--output must be table, json, yaml or csv (got ${o})`, EXIT.USAGE);
}

/** The mode only when asked for (--json, --output, -o); text commands keep text otherwise. */
export function explicitMode(a: Args): Mode | undefined {
  return has(a, "--json") || str(a, "--output") || str(a, "-o") ? outputMode(a) : undefined;
}

/**
 * One record of a stream (events tail, webhooks listen) in the chosen mode: json is one line per
 * record (NDJSON), yaml a `---` document per record, csv a row (header before the first).
 */
export function streamLine(row: Record<string, unknown>, mode: Mode, first: boolean): string {
  if (mode === "json") return `${JSON.stringify(row)}\n`;
  if (mode === "yaml") return `---\n${yamlDoc(row)}`;
  const csv = render([row], "csv");
  return first ? csv : csv.slice(csv.indexOf("\n") + 1);
}

/** One annotation of a CI log: GitHub Actions workflow commands (`::error file=..::message`). */
export interface Annotation {
  level: "error" | "warning" | "notice";
  message: string;
  /** Path of the file, as the repository sees it. */
  file?: string | undefined;
  line?: number | undefined;
  col?: number | undefined;
  /** Shown above the message: the rule that was broken. */
  title?: string | undefined;
}

// Workflow-command escaping: a message escapes %, CR and LF; a property also escapes : and ,
const escData = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s: string) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** The annotations as workflow commands, one per line (nothing when there are none). */
export function annotate(rows: readonly Annotation[]): string {
  return rows
    .map((r) => {
      const props = [
        r.file === undefined ? "" : `file=${escProp(r.file)}`,
        r.line === undefined ? "" : `line=${r.line}`,
        r.col === undefined ? "" : `col=${r.col}`,
        r.title === undefined ? "" : `title=${escProp(r.title)}`,
      ].filter(Boolean);
      return `::${r.level}${props.length ? ` ${props.join(",")}` : ""}::${escData(r.message)}\n`;
    })
    .join("");
}

/**
 * `--format github`: annotations instead of the table. It is the only value besides the
 * command's own formats; anything else is a usage error. GITHUB_ACTIONS does not switch it on:
 * the caller (the action) passes the flag.
 */
export function githubFormat(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value === "github") return true;
  throw new CliError(`--format must be github (got ${value})`, EXIT.USAGE);
}

const PLAIN = /^[A-Za-z_/][\w./@ -]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|~)$/i;

/** YAML that `parseYaml` (apply/yaml.ts) reads back identically. No anchors, strings quoted when ambiguous. */
export function toYaml(v: unknown, ind = ""): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "string")
    return PLAIN.test(v) && !RESERVED.test(v) && !v.endsWith(" ") && !v.includes(" #")
      ? v
      : JSON.stringify(v);
  if (Array.isArray(v)) {
    if (!v.length) return "[]";
    return v
      .map((x) => {
        const s = toYaml(x, `${ind}  `);
        return `\n${ind}- ${isBlock(x) ? s.trimStart() : s}`;
      })
      .join("");
  }
  const e = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  if (!e.length) return "{}";
  return e
    .map(([k, x]) => {
      const key = PLAIN.test(k) && !RESERVED.test(k) && !k.includes(" ") ? k : JSON.stringify(k);
      const s = toYaml(x, `${ind}  `);
      return `\n${ind}${key}:${isBlock(x) ? s : ` ${s}`}`;
    })
    .join("");
}
const isBlock = (x: unknown) =>
  !!x && typeof x === "object" && (Array.isArray(x) ? x.length > 0 : Object.keys(x).length > 0);
export const yamlDoc = (v: unknown) => `${toYaml(v).replace(/^\n/, "")}\n`;

const cell = (v: unknown): string =>
  v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);

function rowsOf(data: unknown): Record<string, unknown>[] | undefined {
  const d = data as { items?: unknown; rows?: unknown; data?: unknown };
  const list = Array.isArray(data)
    ? data
    : Array.isArray(d?.items)
      ? d.items
      : Array.isArray(d?.rows)
        ? d.rows
        : undefined;
  if (!list) return undefined;
  return (list as unknown[]).map((r) =>
    r && typeof r === "object" ? (r as Record<string, unknown>) : { value: r },
  );
}

function columns(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) seen.add(k);
  return [...seen];
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Render API data for a human or a script. Lists become tables or CSV; objects become key/value tables. */
export function render(data: unknown, mode: Mode, width = 60): string {
  if (mode === "json") return `${JSON.stringify(data, null, 2)}\n`;
  if (mode === "yaml") return yamlDoc(data);
  const rows: Record<string, unknown>[] =
    rowsOf(data) ??
    (data && typeof data === "object"
      ? Object.entries(data as Record<string, unknown>).map(([key, value]) => ({ key, value }))
      : [{ value: data }]);
  const cols = columns(rows);
  if (mode === "csv")
    return `${[cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(cell(r[c]))).join(","))].join("\n")}\n`;
  if (!rows.length) return "(none)\n";
  const clip = (s: string) => (s.length > width ? `${s.slice(0, width - 1)}…` : s);
  // A destination's `health` object (IN-17) shows as its state; --output json|yaml|csv carry all of it.
  const shown = (r: Record<string, unknown>, c: string) => {
    const h = r[c] as { state?: unknown } | null;
    return c === "health" && h && typeof h === "object" && typeof h.state === "string"
      ? h.state
      : cell(r[c]);
  };
  const grid = rows.map((r) => cols.map((c) => clip(shown(r, c))));
  const w = cols.map((c, i) => Math.max(c.length, ...grid.map((g) => (g[i] ?? "").length)));
  const line = (xs: string[]) =>
    xs
      .map((x, i) => x.padEnd(w[i] ?? 0))
      .join("  ")
      .trimEnd();
  return `${[line(cols.map((c) => c.toUpperCase())), ...grid.map(line)].join("\n")}\n`;
}

/**
 * The line after an error that has a next step (DX-91): the `bivrotha` command when the body's `fix`
 * names one, else the API call (method, path, headers, body), else the docs page. It is printed,
 * never run: a fix that widens access (an origin, the prod confirmation) is the user's to apply.
 */
export function nextStep(body: unknown): string | undefined {
  const fix = (body as { fix?: unknown } | null)?.fix as
    | { cli?: unknown; api?: Record<string, unknown>; docs?: unknown }
    | undefined;
  if (!fix || typeof fix !== "object") return undefined;
  if (typeof fix.cli === "string" && fix.cli) return `next: ${fix.cli}`;
  const a = fix.api;
  if (a && typeof a.method === "string" && typeof a.path === "string") {
    const h = a.headers && typeof a.headers === "object" ? JSON.stringify(a.headers) : "";
    const b = a.body && typeof a.body === "object" ? JSON.stringify(a.body) : "";
    return `next: ${a.method} ${a.path}${h ? ` with headers ${h}` : ""}${b ? ` and body ${b}` : ""}`;
  }
  return typeof fix.docs === "string" && fix.docs ? `next: see ${fix.docs}` : undefined;
}

/** ANSI colour unless --no-color, NO_COLOR, or not a terminal. */
export function painter(a: Args, env: Record<string, string | undefined>, tty: boolean) {
  const on = tty && !has(a, "--no-color") && !env.NO_COLOR;
  const c = (code: number) => (s: string) => (on ? `\u001b[${code}m${s}\u001b[0m` : s);
  return { red: c(31), green: c(32), yellow: c(33), dim: c(2), bold: c(1) };
}

/** The answer of a write sent with `--dry-run` (DryRunResult, DX-86). */
export interface DryRunBody {
  dryRun: true;
  status: number;
  resource: unknown;
  diff: { path: string; before: unknown; after: unknown }[] | null;
  requires: {
    permission?: string | null;
    feature?: string | null;
    requiredPlan?: string | null;
    planOk?: boolean;
    approval?: { kind: string; name: string; satisfied: boolean } | null;
    confirmEnvironment?: string | null;
  };
  events: string[];
}

export const isDryRun = (v: unknown): v is DryRunBody => {
  const o = v as Partial<DryRunBody> | null;
  return (
    !!o && typeof o === "object" && o.dryRun === true && !!o.requires && Array.isArray(o.events)
  );
};

const show = (v: unknown): string => JSON.stringify(v ?? null);

/** What a dry run would do, for a person: the field diff, what the call needs, the audit events. */
export function renderDryRun(r: DryRunBody): string {
  const out = [`dry run: nothing was changed (the real call answers ${r.status})`];
  if (r.diff === null) out.push("diff: this route cannot show one");
  else if (!r.diff.length) out.push("diff: no field changes");
  else {
    out.push("diff:");
    for (const d of r.diff)
      out.push(`  ${d.path || "(value)"}: ${show(d.before)} -> ${show(d.after)}`);
  }
  const q = r.requires;
  if (q.permission) out.push(`requires permission: ${q.permission}`);
  if (q.feature) {
    const lacks = q.planOk ? "" : " (the org's plan lacks it)";
    out.push(`requires plan: ${q.requiredPlan} for ${q.feature}${lacks}`);
  }
  if (q.approval)
    out.push(
      `requires approval of ${q.approval.kind} "${q.approval.name}": ` +
        (q.approval.satisfied ? "met" : "NOT met (send x-config-approval)"),
    );
  if (q.confirmEnvironment)
    out.push(`requires x-confirm-environment: ${q.confirmEnvironment} (a prod property)`);
  if (r.events.length) out.push(`audit events: ${r.events.join(", ")}`);
  return `${out.join("\n")}\n`;
}
