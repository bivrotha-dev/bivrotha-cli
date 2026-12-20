import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import {
  COHORT_TOOLS,
  type CohortTool,
  importCohorts,
  membersCsv,
  readMembers,
} from "../import/cohorts.ts";
import {
  fromMerge,
  type Merge,
  PEOPLE_TOOLS,
  type PeopleTool,
  planPeople,
  readRows,
  type Skipped,
} from "../import/people.ts";
import { parseCsv } from "../import/vendors.ts";
import { outputMode, render } from "../output.ts";
import type { Env } from "./env.ts";
import { upload } from "./imports.ts";

export const IMPORT_PEOPLE_HELP = `bivrotha import <tool> people <file> --purpose <p> [--purpose <p>...] [--purpose-column <name>] [--namespace <ns>] [--account-ids] [--dry-run]
bivrotha import <tool> merges <file> [--dry-run]
bivrotha import <tool> cohorts <file> [--out bivrotha.json] [--members members.json|csv] [--purpose analytics]
  <tool> is ${PEOPLE_TOOLS.join(", ")}. The file is the tool's people export (NDJSON, a JSON array, an
  object holding the list, or CSV).
  people: each person's traits become one identify event, sent through an import run (the backfill
  lane: nothing is sent downstream) and their id in the tool is mapped (PUT /identity/external,
  namespace = the tool, or --namespace) so ext:<namespace>:<id> reads the profile. The ids are anonymous
  ids; with --account-ids they are your user ids (account:<id>). Consent is yours to assert, so there
  is no default: give --purpose, or a purposes list per row (a purposes field, or the column
  --purpose-column names, which wins over --purpose); a row with neither is skipped and listed. The run
  is recorded in the audit log (import.create). A last-seen time older than the 395 day backfill
  window is stamped at the edge of the window. Prints {people, traitsSent, mappings, skipped, ...}.
  Needs BIVROTHA_PROPERTY_ID and a bvk_ server secret, and schemas.manage for the id mappings.
  merges: each row (an alias call, a merge event, a person with several ids) joins an anonymous id to
  an account, one POST /identity/alias at a time (needs --property).
  cohorts: rule cohorts (property filters, "did event N times in D days", and, or, not) become rule
  audiences; every other cohort (funnels, sequences, formulas, lists, anything unreadable) becomes a
  static audience and is listed with the reason. --members is the cohort member export (rows naming a
  cohort and a person, or {cohort: [ids]}); the members of each static audience are written beside
  --out as <name>.members.csv, to load with 'bivrotha audience members add <id> --file <file>' after
  'bivrotha apply'. The config goes to --out, or to stdout.`;

const NAMESPACE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

const readText = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    throw new CliError(`${file}: ${err instanceof Error ? err.message : err}`, EXIT.NOT_FOUND);
  }
};

const parseRows = (file: string) => {
  try {
    return readRows(readText(file));
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`${file}: ${err instanceof Error ? err.message : err}`, EXIT.INVALID);
  }
};

async function people(e: Env, tool: PeopleTool, file: string): Promise<unknown> {
  const a = e.args;
  const purposes = (a.all.get("--purpose") ?? []).map((p) => p.trim()).filter(Boolean);
  const purposeColumn = str(a, "--purpose-column");
  const namespace = str(a, "--namespace") ?? tool;
  if (!NAMESPACE.test(namespace))
    throw usage("--namespace is a lowercase slug: a-z 0-9 _ . - (max 64)");
  const rows = parseRows(file);
  if (!purposes.length && !purposeColumn && !rows.some((r) => r.purposes))
    throw usage(
      "people import writes traits for people whose consent you assert: give --purpose <p>, or a purposes list per row (--purpose-column <name>)\n" +
        IMPORT_PEOPLE_HELP,
    );
  const plan = planPeople(tool, rows, {
    accountIds: has(a, "--account-ids"),
    purposes,
    namespace,
    ...(purposeColumn ? { purposeColumn } : {}),
  });
  const base = { people: plan.events.length, skipped: plan.skipped, clamped: plan.clamped };
  if (has(a, "--dry-run"))
    return { dryRun: true, ...base, wouldSend: plan.events.length, wouldMap: plan.mappings.length };
  if (!plan.events.length) return { ...base, traitsSent: 0, mappings: 0 };
  const ctx = e.ctx();
  if (!ctx.property)
    throw new CliError(
      "--property (or BIVROTHA_PROPERTY_ID) names the property to import into",
      EXIT.USAGE,
    );
  const c = client({ ...ctx, dryRun: false }, e.fetch);
  const created = (await c.mgmt("POST", "imports", {
    body: {
      propertyId: ctx.property,
      upload: true,
      format: "ndjson",
      label: `people from ${tool}`.slice(0, 120),
      effects: "profile_only",
    },
  })) as { id: string };
  const dir = mkdtempSync(join(tmpdir(), "bv-people-"));
  const tmp = join(dir, "people.ndjson");
  writeFileSync(tmp, `${plan.events.map((x) => JSON.stringify(x)).join("\n")}\n`);
  let up: Awaited<ReturnType<typeof upload>>;
  try {
    up = await upload(e, created.id, tmp);
  } catch (err) {
    e.io.err(
      `the run ${created.id} stays open: continue with 'bivrotha imports upload ${created.id} --file <the rows>'\n`,
    );
    throw err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  let mapped = 0;
  for (let i = 0; i < plan.mappings.length; i += 1000) {
    const r = (await c.mgmt("PUT", "identity/external", {
      body: { mappings: plan.mappings.slice(i, i + 1000) },
    })) as { saved?: number } | null;
    mapped += r?.saved ?? 0;
  }
  const result = {
    ...base,
    importId: created.id,
    traitsSent: up.totals.accepted,
    duplicate: up.totals.duplicate,
    quarantined: up.totals.quarantined,
    rejected: up.totals.rejected,
    mappings: mapped,
  };
  if (!up.totals.rejected) return result;
  e.io.out(render(result, outputMode(a)));
  return EXIT.USAGE;
}

async function merges(e: Env, tool: PeopleTool, file: string): Promise<unknown> {
  const a = e.args;
  const pairs: Merge[] = [];
  const skipped: Skipped[] = [];
  parseRows(file).forEach((r, i) => {
    const m = fromMerge(tool, r);
    if (typeof m === "string") skipped.push({ row: i + 1, why: m });
    else pairs.push(m);
  });
  if (has(a, "--dry-run")) return { dryRun: true, pairs: pairs.length, skipped };
  const ctx = e.ctx();
  if (!ctx.property)
    throw new CliError(
      "--property (or BIVROTHA_PROPERTY_ID) names the property to merge in",
      EXIT.USAGE,
    );
  const c = client({ ...ctx, dryRun: false }, e.fetch);
  let merged = 0;
  const failed: { anonymousId: string; accountId: string; error: string }[] = [];
  for (const p of pairs) {
    try {
      await c.mgmt("POST", "identity/alias", { body: { property: ctx.property, ...p } });
      merged++;
    } catch (err) {
      failed.push({ ...p, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const result = { pairs: pairs.length, merged, failed, skipped };
  if (!failed.length) return result;
  e.io.out(render(result, outputMode(a)));
  return EXIT.ERROR;
}

/** The rows of a member export: {cohort: [ids]}, a JSON array, NDJSON or CSV. */
function memberRows(text: string): Record<string, unknown>[] | Record<string, unknown> {
  if (text.startsWith("[")) return JSON.parse(text) as Record<string, unknown>[];
  if (!text.startsWith("{")) return parseCsv(text);
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1) return lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return JSON.parse(text) as Record<string, unknown>;
}

function cohorts(e: Env, tool: CohortTool, file: string): unknown {
  const a = e.args;
  let json: unknown;
  try {
    json = JSON.parse(readText(file));
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(
      `${file}: not JSON (${err instanceof Error ? err.message : err})`,
      EXIT.INVALID,
    );
  }
  const report = importCohorts(tool, json, str(a, "--purpose") ?? "analytics");
  const out = str(a, "--out");
  const config = { audiences: report.audiences.map((x) => x.entry) };
  const members = str(a, "--members");
  const files: { audience: string; file: string; people: number }[] = [];
  if (members) {
    const text = readText(members).trim();
    let by: Map<string, string[]>;
    try {
      by = readMembers(memberRows(text));
    } catch (err) {
      throw new CliError(`${members}: ${err instanceof Error ? err.message : err}`, EXIT.INVALID);
    }
    const dir = out ? dirname(out) : ".";
    for (const x of report.audiences) {
      if (!x.list) continue;
      const ids = by.get(x.cohortId) ?? by.get(x.cohortName) ?? [];
      if (!ids.length) {
        report.unmapped.push(`${x.name}: the member export has no people for cohort ${x.cohortId}`);
        continue;
      }
      const f = join(dir, `${x.name}.members.csv`);
      writeFileSync(f, membersCsv(ids));
      files.push({ audience: x.name, file: f, people: new Set(ids).size });
    }
  } else {
    for (const x of report.audiences)
      if (x.list)
        report.unmapped.push(`${x.name}: no --members file, so the static audience starts empty`);
  }
  const text = `${JSON.stringify(config, null, 2)}\n`;
  if (out) writeFileSync(out, text);
  else e.io.out(text);
  return {
    audiences: report.audiences.length,
    rule: report.rule,
    static: report.list,
    ...(out ? { written: out } : {}),
    memberFiles: files,
    unmapped: report.unmapped,
  };
}

export const command: Command = {
  names: ["import"],
  when: (a) => ["people", "merges", "cohorts"].includes(a.pos[2] ?? ""),
  summary:
    "`import <tool> people|merges|cohorts <file>`  people, identity merges and cohorts of another tool",
  help: {
    "import people": IMPORT_PEOPLE_HELP,
    "import cohorts": IMPORT_PEOPLE_HELP,
    "import merges": IMPORT_PEOPLE_HELP,
  },
  run(e) {
    const a = e.args;
    const tool = need(
      a,
      1,
      `bivrotha import <tool> people|merges|cohorts <file>\n${IMPORT_PEOPLE_HELP}`,
    );
    const what = a.pos[2] as string;
    const valid: readonly string[] = what === "cohorts" ? COHORT_TOOLS : PEOPLE_TOOLS;
    if (!valid.includes(tool)) throw usage(`<tool> is ${valid.join("|")}\n${IMPORT_PEOPLE_HELP}`);
    const file = need(a, 3, `bivrotha import ${tool} ${what} <file>`);
    if (what === "cohorts") return cohorts(e, tool as CohortTool, file);
    return what === "people"
      ? people(e, tool as PeopleTool, file)
      : merges(e, tool as PeopleTool, file);
  },
};
