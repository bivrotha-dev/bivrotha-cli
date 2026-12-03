import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emitJsonSchema, emitProto, emitTypeScript } from "./emit.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  type Schema,
  validateEventSchema,
} from "./schema.ts";

export const HELP = `net - Bivrotha developer CLI

Usage:
  net generate <schema-dir> --out <dir> [--format ts|json-schema|proto] [--registry <url>]
  net schema validate <schema-dir>
  net schema import <plan.json> --out <dir>   Segment/RudderStack tracking plan -> *.schema.json + unmapped report
  net schema compat <old-dir> <new-dir>     exit 1 if a change needs a bigger version bump than declared (CI gate)
  net --help

Schema files are *.schema.json (JSON Schema subset, title = event name, optional "x-version").`;

export interface IO {
  out(s: string): void;
  err(s: string): void;
}

function loadDir(dir: string): Schema[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Schema);
}

async function fetchRegistry(url: string): Promise<Schema[]> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`registry ${url}: HTTP ${r.status}`);
  const j = (await r.json()) as unknown;
  if (!Array.isArray(j)) throw new Error("registry response must be an array of schemas");
  return j as Schema[];
}

function opt(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function run(args: string[], io: IO): Promise<number> {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    io.out(`${HELP}\n`);
    return 0;
  }
  try {
    if (cmd === "generate") {
      const dir = rest.find((a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--"));
      const registry = opt(rest, "--registry");
      const out = opt(rest, "--out");
      const format = opt(rest, "--format") ?? "ts";
      if ((!dir && !registry) || !out)
        throw new Error("usage: net generate <schema-dir> --out <dir>");
      const schemas = registry ? await fetchRegistry(registry) : loadDir(dir ?? "");
      const bad = schemas.flatMap((s) => validateEventSchema(s).map((e) => `${s.title}: ${e}`));
      if (bad.length) throw new Error(`invalid schemas:\n${bad.join("\n")}`);
      const emitters: Record<string, [string, (s: Schema[]) => string]> = {
        ts: ["events.ts", emitTypeScript],
        "json-schema": ["events.schema.json", emitJsonSchema],
        proto: ["events.proto", (s) => emitProto(s)],
      };
      const e = emitters[format];
      if (!e) throw new Error(`unknown format ${format}`);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, e[0]), e[1](schemas));
      io.out(`wrote ${join(out, e[0])} (${schemas.length} schemas)\n`);
      return 0;
    }
    if (cmd === "schema" && rest[0] === "validate" && rest[1]) {
      const errs = loadDir(rest[1]).flatMap((s) =>
        validateEventSchema(s).map((e) => `${s.title}: ${e}`),
      );
      if (errs.length) {
        io.err(`${errs.join("\n")}\n`);
        return 1;
      }
      io.out("ok\n");
      return 0;
    }
    if (cmd === "schema" && rest[0] === "import" && rest[1]) {
      const oi = rest.indexOf("--out");
      const out = oi > 0 ? rest[oi + 1] : undefined;
      if (!out) throw new Error("usage: net schema import <plan.json> --out <dir>");
      const r = importPlan(JSON.parse(readFileSync(rest[1], "utf8")));
      mkdirSync(out, { recursive: true });
      for (const s of r.schemas)
        writeFileSync(join(out, `${s.title}.schema.json`), `${JSON.stringify(s, null, 2)}\n`);
      io.out(`imported ${r.schemas.length} schemas\n`);
      for (const u of r.unmapped) io.out(`unmapped ${u}\n`);
      return 0;
    }
    if (cmd === "schema" && rest[0] === "compat" && rest[1] && rest[2]) {
      const oldS = new Map(loadDir(rest[1]).map((s) => [s.title, s]));
      let fail = 0;
      for (const n of loadDir(rest[2])) {
        const o = oldS.get(n.title);
        if (!o) continue;
        const { level, reasons } = diffSchemas(o, n);
        const ok = bumpSatisfies(o["x-version"] ?? "1.0.0", n["x-version"] ?? "1.0.0", level);
        io.out(`${n.title}: ${level}${ok ? "" : " (version bump insufficient)"}\n`);
        for (const r of reasons) io.out(`  ${r}\n`);
        if (!ok) fail = 1;
      }
      for (const t of oldS.keys()) {
        if (!loadDir(rest[2]).some((n) => n.title === t)) {
          io.err(`${t}: removed (old versions must stay readable)\n`);
          fail = 1;
        }
      }
      return fail;
    }
    io.err(`unknown command: ${args.join(" ")}\n\n${HELP}\n`);
    return 2;
  } catch (e) {
    io.err(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}
