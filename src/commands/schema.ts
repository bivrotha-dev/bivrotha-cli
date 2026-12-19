import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Args, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  type Schema,
  validateEventSchema,
} from "../schema.ts";
import type { Env } from "./env.ts";

/** Every *.schema.json of a directory, by file name. */
export function loadDir(dir: string): Schema[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Schema);
}

function schemaCmd(a: Args, e: Env): number {
  const sub = a.pos[1];
  if (sub === "validate") {
    const d = need(a, 2, "bivrotha schema validate <schema-dir>");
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
    const oldDir = need(a, 2, "bivrotha schema compat <old-dir> <new-dir>");
    const newDir = need(a, 3, "bivrotha schema compat <old-dir> <new-dir>");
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
  throw usage("bivrotha schema validate|import|compat");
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
  when: (a) => ["validate", "import", "compat"].includes(a.pos[1] ?? ""),
  run: (e) => schemaCmd(e.args, e),
};
