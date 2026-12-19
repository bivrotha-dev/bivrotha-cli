import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseText } from "../apply/load.ts";
import { META } from "../apply/plan.ts";
import { type Args, CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import {
  DEFAULT_REGISTER,
  emitAugment,
  emitFlags,
  emitJsonSchema,
  emitProto,
  emitTypeScript,
  emitValidators,
  emitZod,
  type FlagDef,
  flagDefs,
} from "../emit.ts";
import { emitBiomeGrit } from "../emit-biome.ts";
import {
  emitDart,
  emitGo,
  emitKotlin,
  emitPython,
  emitSwift,
  trackedCalls,
} from "../emit-langs.ts";
import { client } from "../http.ts";
import { type Annotation, annotate } from "../output.ts";
import {
  loadDir,
  registryToSchemas,
  type Schema,
  validateEventSchema,
  validateSchema,
} from "../schema.ts";
import type { Env } from "./env.ts";

/** `--registry <url>`: bare schemas or registry rows. The login's token is sent only to its own API host. */
async function fetchRegistry(url: string, e: Env): Promise<Schema[]> {
  const c = e.ctx();
  const auth = c.token && url.startsWith(`${c.apiUrl}/`) ? `Bearer ${c.token}` : undefined;
  const r = await (auth ? e.fetch(url, { headers: { authorization: auth } }) : e.fetch(url));
  if (!r.ok) throw new Error(`registry ${url}: HTTP ${r.status}`);
  return registryToSchemas(await r.json());
}

/** `--register[=pkg,pkg]`: packages whose `Register` the output merges into; `--no-register` for none. */
function registerOf(a: Args): string[] {
  if (has(a, "--no-register")) return [];
  const v = str(a, "--register");
  return v ? v.split(/\s*,\s*/).filter(Boolean) : DEFAULT_REGISTER;
}

// `codegen:` is this command's block of the config file, not a resource: plan and apply skip it.
if (!META.includes("codegen")) META.push("codegen");

/** `codegen.calls` of ./bivrotha.yaml (or .yml / .json), so CI and editors scan the same wrapper names. */
export function configCalls(): string[] {
  for (const f of ["bivrotha.yaml", "bivrotha.yml", "bivrotha.json"]) {
    if (!existsSync(f)) continue;
    const calls = (parseText(readFileSync(f, "utf8")).codegen as { calls?: unknown } | undefined)
      ?.calls;
    return Array.isArray(calls) ? calls.filter((c): c is string => typeof c === "string") : [];
  }
  return [];
}

/** `--out`: a directory (the format's file name is used) or, when it has an extension, the file itself. */
function target(out: string, name: string): string {
  const file = /\.[A-Za-z0-9]+$/.test(out) && !(existsSync(out) && statSync(out).isDirectory());
  mkdirSync(file ? dirname(out) : out, { recursive: true });
  return file ? out : join(out, name);
}

/** `generate flags --out <dir> (--live | <config.yaml>)`: flag keys, variants and value types. */
async function generateFlags(a: Args, e: Env): Promise<number> {
  const use = "bivrotha generate flags (--live | <config.yaml>) --out <dir>";
  const out = str(a, "--out");
  const file = a.pos[2];
  if (!out || (!has(a, "--live") && !file)) throw usage(use);
  let flags: FlagDef[];
  if (has(a, "--live")) {
    const c = client(e.ctx(), e.fetch);
    if (!c.ctx.property) throw usage(`${use}   (--live needs --property or --env)`);
    flags = flagDefs(await c.mgmt("GET", "flags", { query: { propertyId: c.ctx.property } }));
  } else flags = flagDefs(parseText(readFileSync(file ?? "", "utf8")).flags);
  const path = target(out, "flags.ts");
  writeFileSync(path, emitFlags(flags, registerOf(a)));
  e.io.out(`wrote ${path} (${new Set(flags.map((f) => f.key)).size} flags)\n`);
  return EXIT.OK;
}

const EMITTERS: Record<string, [string, (s: Schema[]) => string]> = {
  ts: ["events.ts", emitTypeScript],
  swift: ["BivrothaEvents.swift", emitSwift],
  kotlin: ["BivrothaEvents.kt", (s) => emitKotlin(s)],
  python: ["bivrotha_events.py", emitPython],
  go: ["events.go", (s) => emitGo(s)],
  dart: ["bivrotha_events.dart", emitDart],
  zod: ["events.zod.ts", emitZod],
  "json-schema": ["events.schema.json", emitJsonSchema],
  proto: ["events.proto", (s) => emitProto(s)],
};

const SRC_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|swift|kt|py|go|dart|vue|svelte)$/;
const SKIP_DIR = new Set(["node_modules", ".git", "dist", "build", ".next", "vendor", "Pods"]);
export function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (SKIP_DIR.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SRC_EXT.test(f)) out.push(p);
  }
  return out;
}

async function generate(a: Args, e: Env): Promise<number> {
  if (a.pos[1] === "flags") return generateFlags(a, e);
  const dir = a.pos[1];
  const registry = str(a, "--registry");
  const live = has(a, "--live");
  const check = str(a, "--check");
  // `--format github` (annotations) is for --check; for the code generators --format is the language
  const github = check !== undefined && str(a, "--format") === "github";
  if (!dir && !registry && !live)
    throw usage(
      "bivrotha generate (<schema-dir> | --live) --out <dir> | --biome <file.grit> | --check <src-dir>",
    );
  const load = async () => {
    if (!live && !registry) {
      const schemas = loadDir(dir ?? "");
      const bad = schemas.flatMap((s) => validateEventSchema(s).map((x) => `${s.title}: ${x}`));
      if (bad.length) throw new CliError(`invalid schemas:\n${bad.join("\n")}`, EXIT.INVALID);
      return schemas;
    }
    // The registry already accepted these; a shape the generator does not know is a note, not a stop.
    const c = live ? client(e.ctx(), e.fetch) : undefined;
    const schemas = c
      ? registryToSchemas(await c.mgmt("GET", "schemas", { query: { propertyId: c.ctx.property } }))
      : await fetchRegistry(registry ?? "", e);
    for (const s of schemas)
      for (const x of validateSchema(s)) e.io.err(`warning: ${s.title}: ${x}\n`);
    return schemas;
  };
  if (check) {
    const known = new Set((await load()).map((s) => s.title));
    const calls = [...(str(a, "--call")?.split(",") ?? []), ...configCalls()];
    const files = walk(check);
    const missing = new Set<string>();
    const rows: Annotation[] = [];
    let sites = 0;
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const n of trackedCalls(text, calls)) {
        sites++;
        if (known.has(n)) continue;
        missing.add(`${f}: tracks "${n}", which has no schema`);
        const at = text.split("\n").findIndex((l) => l.includes(n));
        rows.push({
          level: "error",
          message: `tracks "${n}", which has no schema`,
          file: f.split("\\").join("/"),
          line: at < 0 ? 1 : at + 1,
          title: "generate check",
        });
      }
    }
    if (github) {
      if (sites === 0)
        rows.push({
          level: "error",
          message: "no call sites found: name your wrapper functions with --call",
          title: "generate check",
        });
      e.io.out(annotate(rows));
      return rows.length ? EXIT.ERROR : EXIT.OK;
    }
    e.io.out(`checked ${sites} call sites in ${files.length} files\n`);
    if (sites === 0) {
      e.io.err(
        "no call sites found: name your wrapper functions with --call analytics.track,trackEvent (or codegen.calls in bivrotha.yaml)\n",
      );
      return EXIT.ERROR;
    }
    if (missing.size) {
      e.io.err(`${[...missing].join("\n")}\n`);
      return EXIT.ERROR;
    }
    e.io.out(`ok: every tracked event has a schema (${known.size} schemas)\n`);
    return EXIT.OK;
  }
  const out = str(a, "--out");
  const biome = str(a, "--biome");
  if (!out && !biome) throw usage("bivrotha generate (<schema-dir> | --live) --out <dir>");
  const asked = str(a, "--format") ?? "ts";
  const format = asked === "ts" && has(a, "--augment") ? "ts-augment" : asked;
  const em: [string, (s: Schema[]) => string] | undefined =
    format === "ts-augment"
      ? ["bivrotha-events.d.ts", (s) => emitAugment(s, registerOf(a))]
      : EMITTERS[format];
  if (!em) throw usage(`--format: one of ${[...Object.keys(EMITTERS), "ts-augment"].join(", ")}`);
  const validators = has(a, "--validators");
  if (validators && format !== "ts" && format !== "ts-augment")
    throw usage("--validators goes with --format ts or ts-augment");
  if (validators && !out) throw usage("--validators needs --out");
  const once = async () => {
    const schemas = await load();
    if (out) {
      const path = target(out, em[0]);
      writeFileSync(path, em[1](schemas));
      e.io.out(`wrote ${path} (${schemas.length} events)\n`);
      if (validators) {
        const v = join(dirname(path), "events.validators.ts");
        writeFileSync(v, emitValidators(schemas));
        e.io.out(`wrote ${v}\n`);
      }
    }
    if (biome) {
      const path = target(biome, "bivrotha-events.grit");
      const calls = [...(str(a, "--call")?.split(",") ?? []), ...configCalls()];
      writeFileSync(path, emitBiomeGrit(schemas, calls));
      e.io.out(`wrote ${path} (${schemas.length} events)\n`);
    }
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

export const command: Command = {
  names: ["generate"],
  run: (e) => generate(e.args, e),
  complete: { generate: ["flags"] },
};
