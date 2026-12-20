import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Args, CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { trackedSites } from "../emit-langs.ts";
import { client } from "../http.ts";
import { type Annotation, annotate, githubFormat } from "../output.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  loadDir,
  readSchemaFile,
  type Schema,
  validateEventSchema,
} from "../schema.ts";
import {
  type CallSite,
  type ImpactItem,
  impactChanges,
  renderReview,
  reviewSchemas,
  verdictOf,
} from "../schema-review.ts";
import type { Env } from "./env.ts";
import { configCalls, walk } from "./generate.ts";

/** The `*.schema.json` files of a directory with their paths, in the order loadDir reads them. */
const filesOf = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => ({
      file: join(dir, f).split("\\").join("/"),
      schema: readSchemaFile(join(dir, f)),
    }));

/** The line a schema file names itself on (its `title`), for an annotation; 1 when it has none. */
function titleLine(file: string): number {
  const i = readFileSync(file, "utf8")
    .split("\n")
    .findIndex((l) => l.includes('"title"'));
  return i < 0 ? 1 : i + 1;
}

const REVIEW_USAGE =
  "bivrotha schema review <base-dir> <head-dir> [--src <dir>] [--org <id>] [--format markdown|json]";

/** `schema review`: one pull request comment about the schemas that changed between two directories. */
async function review(a: Args, e: Env): Promise<number> {
  const baseDir = need(a, 2, REVIEW_USAGE);
  const headDir = need(a, 3, REVIEW_USAGE);
  const format = str(a, "--format") ?? "markdown";
  if (format !== "markdown" && format !== "json") throw usage(REVIEW_USAGE);
  // A pull request that adds the first schema has no base directory.
  const reviews = reviewSchemas(existsSync(baseDir) ? loadDir(baseDir) : [], loadDir(headDir));
  const src = str(a, "--src");
  let sites: CallSite[] | undefined;
  if (src) {
    if (!existsSync(src)) throw new CliError(`--src ${src}: no such directory`, EXIT.NOT_FOUND);
    const calls = [...(str(a, "--call")?.split(",") ?? []), ...configCalls()];
    const changed = new Set(reviews.filter((r) => r.status !== "added").map((r) => r.event));
    sites = walk(src).flatMap((file) =>
      trackedSites(readFileSync(file, "utf8"), calls)
        .filter((s) => changed.has(s.event))
        .map((s) => ({ event: s.event, file, line: s.line })),
    );
  }
  const ctx = e.ctx();
  const changes = impactChanges(reviews);
  let impact: ImpactItem[] | undefined;
  let impactError: string | undefined;
  if (changes.length && ctx.token && ctx.org) {
    try {
      const r = (await client(ctx, e.fetch).mgmt("POST", "schemas/impact", {
        body: { changes },
      })) as { items?: ImpactItem[] } | null;
      impact = r?.items ?? [];
    } catch (err) {
      // The review stands without dependents; say so in the comment instead of failing it.
      impactError = err instanceof Error ? err.message : String(err);
    }
  }
  const verdict = verdictOf(reviews);
  if (format === "json")
    e.io.out(
      `${JSON.stringify({ verdict, reviews, callSites: sites ?? null, impact: impact ?? null, impactError }, null, 2)}\n`,
    );
  else e.io.out(renderReview({ reviews, sites, impact, impactError, dashboard: ctx.apiUrl }));
  return verdict === "breaking" ? EXIT.ERROR : EXIT.OK;
}

function schemaCmd(a: Args, e: Env): number | Promise<number> {
  const sub = a.pos[1];
  if (sub === "validate") {
    const d = need(a, 2, "bivrotha schema validate <schema-dir> [--format github]");
    if (githubFormat(str(a, "--format"))) {
      const rows: Annotation[] = filesOf(d).flatMap(({ file, schema }) =>
        validateEventSchema(schema).map((x) => ({
          level: "error" as const,
          message: `${schema.title}: ${x}`,
          file,
          line: titleLine(file),
          title: "schema validate",
        })),
      );
      e.io.out(annotate(rows));
      return rows.length ? EXIT.ERROR : EXIT.OK;
    }
    const errs = loadDir(d).flatMap((s) => validateEventSchema(s).map((x) => `${s.title}: ${x}`));
    if (errs.length) {
      e.io.err(`${errs.join("\n")}\n`);
      return EXIT.ERROR;
    }
    e.io.out("ok\n");
    return EXIT.OK;
  }
  if (sub === "import") {
    const f = need(a, 2, "bivrotha schema import <plan.json> --out <dir>");
    const out = str(a, "--out");
    if (!out) throw usage("bivrotha schema import <plan.json> --out <dir>");
    return writeSchemas(e, importPlan(JSON.parse(readFileSync(f, "utf8"))), out);
  }
  if (sub === "compat") {
    const oldDir = need(a, 2, "bivrotha schema compat <old-dir> <new-dir> [--format github]");
    const newDir = need(a, 3, "bivrotha schema compat <old-dir> <new-dir> [--format github]");
    if (githubFormat(str(a, "--format"))) return compatAnnotations(e, oldDir, newDir);
    const oldS = new Map(loadDir(oldDir).map((s) => [s.title, s]));
    const next = loadDir(newDir);
    let fail = 0;
    for (const n of next) {
      const o = oldS.get(n.title);
      if (!o) continue;
      const { level, reasons } = diffSchemas(o, n);
      const ok = bumpSatisfies(o["x-version"] ?? "1.0.0", n["x-version"] ?? "1.0.0", level);
      e.io.out(`${n.title}: ${level}${ok ? "" : " (version bump insufficient)"}\n`);
      for (const r of reasons) e.io.out(`  ${r}\n`);
      if (!ok) fail = 1;
    }
    for (const t of oldS.keys())
      if (!next.some((n) => n.title === t)) {
        e.io.err(`${t}: removed (old versions must stay readable)\n`);
        fail = 1;
      }
    return fail;
  }
  if (sub === "review") return review(a, e);
  throw usage("bivrotha schema validate|import|compat|review");
}

/**
 * `schema compat --format github`: a change that needs a bigger version bump than it got, and a
 * removed schema, are errors on the schema's file; a compatible change is a notice.
 */
function compatAnnotations(e: Env, oldDir: string, newDir: string): number {
  const oldS = new Map(filesOf(oldDir).map((x) => [x.schema.title, x]));
  const rows: Annotation[] = [];
  let fail = 0;
  const next = filesOf(newDir);
  for (const { file, schema: n } of next) {
    const o = oldS.get(n.title)?.schema;
    if (!o) continue;
    const { level, reasons } = diffSchemas(o, n);
    const ok = bumpSatisfies(o["x-version"] ?? "1.0.0", n["x-version"] ?? "1.0.0", level);
    if (ok && level === "none") continue;
    if (!ok) fail = 1;
    rows.push({
      level: ok ? "notice" : "error",
      message: `${n.title}: ${level} change${ok ? "" : " (version bump insufficient)"}\n${reasons.join("\n")}`,
      file,
      line: titleLine(file),
      title: "schema compat",
    });
  }
  for (const [title, { file }] of oldS)
    if (!next.some((x) => x.schema.title === title)) {
      fail = 1;
      rows.push({
        level: "error",
        message: `${title}: removed (old versions must stay readable)`,
        file,
        line: 1,
        title: "schema compat",
      });
    }
  e.io.out(annotate(rows));
  return fail;
}

export function writeSchemas(
  e: Env,
  r: { schemas: Schema[]; unmapped: string[] },
  out: string,
): number {
  mkdirSync(out, { recursive: true });
  for (const s of r.schemas)
    writeFileSync(join(out, `${s.title}.schema.json`), `${JSON.stringify(s, null, 2)}\n`);
  e.io.out(`imported ${r.schemas.length} schemas\n`);
  for (const u of r.unmapped) e.io.out(`unmapped ${u}\n`);
  return EXIT.OK;
}

export const command: Command = {
  names: ["schema"],
  // any other sub-command is not ours: `schema` then fails as an unknown command
  when: (a) => ["validate", "import", "compat", "review"].includes(a.pos[1] ?? ""),
  run: (e) => schemaCmd(e.args, e),
};
