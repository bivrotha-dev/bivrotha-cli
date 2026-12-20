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
import { client, errorText, exitFor, pin } from "../http.ts";
import { type Annotation, annotate } from "../output.ts";
import {
  loadDir,
  registryToSchemas,
  type Schema,
  TRAITS,
  validateEventSchema,
  validateSchema,
} from "../schema.ts";
import type { Env } from "./env.ts";

/**
 * `--registry <url or file>`: bare schemas, registry rows or a tracking-plan bundle. The login's
 * token is sent only to its own API host.
 */
async function fetchRegistry(url: string, e: Env): Promise<Schema[]> {
  if (!/^https?:\/\//.test(url) && existsSync(url))
    return registryToSchemas(JSON.parse(readFileSync(url, "utf8")));
  const c = e.ctx();
  const auth = c.token && url.startsWith(`${c.apiUrl}/`) ? `Bearer ${c.token}` : undefined;
  const r = await (auth ? e.fetch(url, { headers: { authorization: auth } }) : e.fetch(url));
  if (!r.ok) throw new Error(`registry ${url}: HTTP ${r.status}`);
  return registryToSchemas(await r.json());
}

/** What GET /schemas/bundle answered: the document, or that the ETag we sent still holds. */
type Bundle = { unchanged: true; etag: string } | { unchanged: false; etag: string; doc: unknown };

/** The unquoted ETag of a header value or of the bundle's own `x-bv-etag`. */
const bare = (t: string) => t.replace(/^W\//, "").replace(/^"|"$/g, "");

/**
 * `--api` (EV-64): the effective tracking plan, vocabulary included, from GET /schemas/bundle with
 * the login's token, for `--property` when given. With `known` (the saved plan's ETag) the call is
 * conditional and a 304 comes back as `unchanged`.
 */
async function fetchBundle(e: Env, known?: string): Promise<Bundle> {
  const c = e.ctx();
  if (!c.token)
    throw new CliError(
      "not logged in: run `bivrotha login`, pass --token, or set BIVROTHA_TOKEN",
      EXIT.AUTH,
    );
  const q = new URLSearchParams({ format: "jsonschema" });
  if (c.org) q.set("orgId", c.org);
  if (c.property) q.set("propertyId", c.property);
  const url = `${c.apiUrl}/api/v1/schemas/bundle?${q}`;
  const headers = {
    authorization: `Bearer ${c.token}`,
    "user-agent": "bivrotha-cli",
    ...pin(c),
    ...(known ? { "if-none-match": `"${known}"` } : {}),
  };
  let r: Awaited<ReturnType<typeof fetch>>;
  try {
    r = await e.fetch(url, { headers });
  } catch (err) {
    throw new CliError(`GET ${url}: ${err instanceof Error ? err.message : err}`, EXIT.UNAVAILABLE);
  }
  if (r.status === 304 && known) return { unchanged: true, etag: known };
  const text = await r.text();
  if (!r.ok)
    throw new CliError(`GET ${url.split("?")[0]}: ${errorText(r.status, text)}`, exitFor(r.status));
  const doc = JSON.parse(text) as { "x-bv-etag"?: string };
  return { unchanged: false, etag: bare(r.headers.get("etag") ?? doc["x-bv-etag"] ?? ""), doc };
}

/**
 * The ETag a saved plan records: the `x-bv-etag` of a saved bundle (`--format json-schema`), else the
 * one in the `<file>.etag` next to a generated file.
 */
function savedEtag(path: string): string | undefined {
  try {
    if (path.endsWith(".json"))
      return (JSON.parse(readFileSync(path, "utf8")) as { "x-bv-etag"?: string })["x-bv-etag"];
    return bare(readFileSync(`${path}.etag`, "utf8").trim()) || undefined;
  } catch {
    return undefined;
  }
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
  // `--api` alone (no URL after it) reads the plan from the API; `--api <url>` is the API host
  const fromApi = a.flags.get("--api") === true;
  const check = str(a, "--check");
  // `--format github` (annotations) is for --check; for the code generators --format is the language
  const github = check !== undefined && str(a, "--format") === "github";
  if (!dir && !registry && !live && !fromApi)
    throw usage(
      "bivrotha generate (<schema-dir> | --live | --api) --out <dir> | --biome <file.grit> | --check <src-dir>",
    );
  if (fromApi && (dir || registry || live))
    throw usage("--api reads the plan from the API: leave out <schema-dir>, --live and --registry");
  if (has(a, "--if-changed") && !(fromApi && str(a, "--out")))
    throw usage("--if-changed goes with --api and --out");
  const ofBundle = (doc: unknown) => {
    const schemas = registryToSchemas(doc);
    for (const s of schemas)
      for (const x of validateSchema(s)) e.io.err(`warning: ${s.title}: ${x}\n`);
    return schemas;
  };
  const load = async () => {
    if (fromApi) {
      const got = await fetchBundle(e); // no ETag sent: never a 304
      return ofBundle(got.unchanged ? [] : got.doc);
    }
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
    let got: Extract<Bundle, { unchanged: false }> | undefined;
    if (fromApi) {
      const known = has(a, "--if-changed") && out ? savedEtag(target(out, em[0])) : undefined;
      const b = await fetchBundle(e, known);
      if (b.unchanged) {
        e.io.out(`unchanged: ${target(out ?? "", em[0])} already holds the plan ${b.etag}\n`);
        return;
      }
      got = b;
    }
    const schemas = got ? ofBundle(got.doc) : await load();
    // the trait plan is not an event (EV-63)
    const events = schemas.filter((s) => s.title !== TRAITS).length;
    if (out) {
      const path = target(out, em[0]);
      // a saved bundle is the whole document (it records its ETag); the other formats leave the ETag beside the file
      const saved = got && format === "json-schema";
      writeFileSync(path, saved ? `${JSON.stringify(got?.doc, null, 2)}\n` : em[1](schemas));
      if (got && !saved) writeFileSync(`${path}.etag`, `"${got.etag}"\n`);
      e.io.out(`wrote ${path} (${events} events)\n`);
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
      e.io.out(`wrote ${path} (${events} events)\n`);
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
