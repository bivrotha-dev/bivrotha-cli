import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Args, CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { emitJsonSchema, emitProto, emitTypeScript } from "../emit.ts";
import {
  emitDart,
  emitGo,
  emitKotlin,
  emitPython,
  emitSwift,
  trackedNames,
} from "../emit-langs.ts";
import type { Fetch } from "../http.ts";
import { type Schema, validateEventSchema } from "../schema.ts";
import type { Env } from "./env.ts";
import { loadDir } from "./schema.ts";

async function fetchRegistry(url: string, f: Fetch): Promise<Schema[]> {
  const r = await f(url);
  if (!r.ok) throw new Error(`registry ${url}: HTTP ${r.status}`);
  const j = (await r.json()) as unknown;
  if (!Array.isArray(j)) throw new Error("registry response must be an array of schemas");
  return j as Schema[];
}

const EMITTERS: Record<string, [string, (s: Schema[]) => string]> = {
  ts: ["events.ts", emitTypeScript],
  swift: ["BivrothaEvents.swift", emitSwift],
  kotlin: ["BivrothaEvents.kt", (s) => emitKotlin(s)],
  python: ["bivrotha_events.py", emitPython],
  go: ["events.go", (s) => emitGo(s)],
  dart: ["bivrotha_events.dart", emitDart],
  "json-schema": ["events.schema.json", emitJsonSchema],
  proto: ["events.proto", (s) => emitProto(s)],
};

const SRC_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|swift|kt|py|go|dart|vue|svelte)$/;
const SKIP_DIR = new Set(["node_modules", ".git", "dist", "build", ".next", "vendor", "Pods"]);
function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (SKIP_DIR.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SRC_EXT.test(f)) out.push(p);
  }
  return out;
}

async function generate(a: Args, e: Env): Promise<number> {
  const dir = a.pos[1];
  const registry = str(a, "--registry");
  const check = str(a, "--check");
  if (!dir && !registry)
    throw usage("bivrotha generate <schema-dir> --out <dir> | --check <src-dir>");
  const load = async () => {
    const schemas = registry ? await fetchRegistry(registry, e.fetch) : loadDir(dir ?? "");
    const bad = schemas.flatMap((s) => validateEventSchema(s).map((x) => `${s.title}: ${x}`));
    if (bad.length) throw new CliError(`invalid schemas:\n${bad.join("\n")}`, EXIT.INVALID);
    return schemas;
  };
  if (check) {
    const known = new Set((await load()).map((s) => s.title));
    const missing: string[] = [];
    for (const f of walk(check))
      for (const n of trackedNames(readFileSync(f, "utf8")))
        if (!known.has(n)) missing.push(`${f}: tracks "${n}", which has no schema`);
    if (missing.length) {
      e.io.err(`${missing.join("\n")}\n`);
      return EXIT.ERROR;
    }
    e.io.out(`ok: every tracked event has a schema (${known.size} schemas)\n`);
    return EXIT.OK;
  }
  const out = str(a, "--out");
  if (!out) throw usage("bivrotha generate <schema-dir> --out <dir>");
  const format = str(a, "--format") ?? "ts";
  const em = EMITTERS[format];
  if (!em) throw usage(`--format: one of ${Object.keys(EMITTERS).join(", ")}`);
  const once = async () => {
    const schemas = await load();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, em[0]), em[1](schemas));
    e.io.out(`wrote ${join(out, em[0])} (${schemas.length} schemas)\n`);
  };
  await once();
  if (!has(a, "--watch") || !dir) return EXIT.OK;
  e.io.err(`watching ${dir}; Ctrl-C to stop\n`);
  // Poll mtimes: fs.watch misses edits on some editors and network filesystems.
  let last = "";
  const stamp = () =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".schema.json"))
      .map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`)
      .join("|");
  last = stamp();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const s = stamp();
      if (s === last) return;
      last = s;
      once().catch((err) => e.io.err(`${err instanceof Error ? err.message : err}\n`));
    }, 500);
    process.on("SIGINT", () => {
      clearInterval(timer);
      resolve(EXIT.OK);
    });
  });
}

export const command: Command = { names: ["generate"], run: (e) => generate(e.args, e) };
