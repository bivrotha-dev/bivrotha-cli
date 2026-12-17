import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyChanges, planAgainstLive } from "./apply/client.ts";
import { formatPlan, parseConfig } from "./apply/plan.ts";
import { emitJsonSchema, emitProto, emitTypeScript } from "./emit.ts";
import { FLAGS_HELP, runFlags } from "./flags.ts";
import { DEFAULT_CATALOG_MAP, formatReport, importSegment } from "./import/segment.ts";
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
  net plan <config.yaml> --api <url> [--org <id>] [--prune]    diff config against the live workspace
  net apply <config.yaml> --api <url> [--org <id>] [--prune] [--yes] [--confirm-prod]
                                           apply the diff (idempotent); asks first unless --yes; token from NET_API_TOKEN, org from NET_ORG
  net import segment <export.json> [--out <config.yaml>] [--map slug=catalogId]   dry-run report; --out writes JSON config
${FLAGS_HELP}
  net --help

Schema files are *.schema.json (JSON Schema subset, title = event name, optional "x-version").`;

export interface IO {
  out(s: string): void;
  err(s: string): void;
  /** Interactive yes/no; absent when stdin is not a terminal. */
  confirm?(question: string): Promise<boolean>;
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
    if ((cmd === "plan" || cmd === "apply") && rest[0]) {
      const api = opt(rest, "--api") ?? process.env.NET_API_URL;
      if (!api) throw new Error(`usage: net ${cmd} <config.yaml> --api <url>`);
      const a = {
        base: api,
        token: process.env.NET_API_TOKEN,
        org: opt(rest, "--org") ?? process.env.NET_ORG,
        confirmProd: rest.includes("--confirm-prod"),
        http: fetch,
      };
      const changes = await planAgainstLive(
        a,
        parseConfig(readFileSync(rest[0], "utf8")),
        rest.includes("--prune"),
      );
      io.out(formatPlan(changes));
      if (cmd === "apply" && changes.length) {
        if (!rest.includes("--yes") && !rest.includes("-y")) {
          if (!io.confirm) throw new Error("not a terminal: pass --yes to apply without a prompt");
          const del = changes.filter((c) => c.op === "delete").length;
          const warn = del ? `, including ${del} DELETION(S) that cannot be undone` : "";
          if (!(await io.confirm(`Apply ${changes.length} change(s)${warn}?`))) {
            io.err("aborted, nothing applied\n");
            return 1;
          }
        }
        await applyChanges(a, changes);
      }
      return 0;
    }
    if (cmd === "flags" || cmd === "experiments") {
      const api = opt(rest, "--api") ?? process.env.NET_API_URL;
      if (!api) throw new Error(`usage: net ${cmd} <command> --api <url>`);
      return await runFlags(cmd, rest, io, {
        base: api,
        token: process.env.NET_API_TOKEN,
        org: opt(rest, "--org") ?? process.env.NET_ORG,
        http: fetch,
      });
    }
    if (cmd === "import" && rest[0] === "segment" && rest[1]) {
      const map = { ...DEFAULT_CATALOG_MAP };
      rest.forEach((x, i) => {
        if (x === "--map") {
          const [k, v] = (rest[i + 1] ?? "").split("=");
          if (k && v) map[k] = v;
        }
      });
      const r = importSegment(JSON.parse(readFileSync(rest[1], "utf8")), map);
      io.out(formatReport(r));
      const out = opt(rest, "--out");
      if (out) writeFileSync(out, `${JSON.stringify(r.config, null, 2)}\n`);
      return 0;
    }
    io.err(`unknown command: ${args.join(" ")}\n\n${HELP}\n`);
    return 2;
  } catch (e) {
    io.err(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}
