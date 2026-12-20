import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { loadRaw, parseText } from "../apply/load.ts";
import { stringifyYaml } from "../apply/yaml.ts";
import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { VERSION } from "../meta.ts";
import type { Schema } from "../schema.ts";
import {
  checkFixtures,
  configDefaults,
  createDevEdge,
  type DevConfig,
  type DevOptions,
  type Fixtures,
} from "./dev-edge.ts";
import { fromRecorded, isRecorded, replayEnvelopes } from "./dev-fixture.ts";
import type { Env } from "./env.ts";

/** Field errors for one value against the registry's JSON Schema subset. Path-qualified, like the edge's 400s. */
export function validateValue(s: Schema, v: unknown, path = "$"): string[] {
  if (v === undefined || v === null) return [];
  if (s.enum && !s.enum.includes(v as string | number))
    return [`${path}: must be one of ${s.enum.join(", ")}`];
  switch (s.type) {
    case "string":
      return typeof v === "string" ? [] : [`${path}: expected string`];
    case "integer":
      return Number.isInteger(v) ? [] : [`${path}: expected integer`];
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? [] : [`${path}: expected number`];
    case "boolean":
      return typeof v === "boolean" ? [] : [`${path}: expected boolean`];
    case "array":
      if (!Array.isArray(v)) return [`${path}: expected array`];
      return s.items
        ? v.flatMap((x, i) => validateValue(s.items as Schema, x, `${path}[${i}]`))
        : [];
    default: {
      if (typeof v !== "object" || Array.isArray(v)) return [`${path}: expected object`];
      const o = v as Record<string, unknown>;
      const errs = (s.required ?? [])
        .filter((r) => o[r] === undefined)
        .map((r) => `${path}.${r}: required`);
      for (const [k, x] of Object.entries(o)) {
        const p = s.properties?.[k];
        if (p) errs.push(...validateValue(p, x, `${path}.${k}`));
        else if (s.additionalProperties === false) errs.push(`${path}.${k}: not in schema`);
      }
      return errs;
    }
  }
}

// Like the edge: any UUID is accepted (non-v7 ids are mapped to a stable v7 there).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Receipt {
  eventId: string;
  /** `anonymous`: stored consent leaves the event no purpose (reason `declined`), as on the edge. */
  status: "accepted" | "quarantined" | "rejected" | "anonymous";
  reason?: string;
  errors?: string[];
}

/** The edge envelope checks (T4, T5) plus the schema registry, each failure naming the field. */
export function checkEvent(
  ev: Record<string, unknown>,
  schemas: Map<string, Schema>,
  strict: boolean,
): Receipt {
  // An omitted eventId is generated, as the edge does.
  const id = ev.eventId == null || ev.eventId === "" ? randomUUID() : String(ev.eventId);
  const env: string[] = [];
  if (!UUID.test(id)) env.push("eventId: must be a UUID");
  if (typeof ev.eventName !== "string" || !ev.eventName) env.push("eventName: required");
  if (!Array.isArray(ev.purposes) || !ev.purposes.length)
    env.push("purposes: at least one purpose required");
  if (typeof ev.occurredAt !== "string" || Number.isNaN(Date.parse(ev.occurredAt)))
    env.push("occurredAt: RFC 3339 time required");
  const subj = ev.subject as Record<string, unknown> | undefined;
  if (
    !subj ||
    typeof subj !== "object" ||
    !Object.values(subj).some((x) => typeof x === "string" && x)
  )
    env.push("subject: one identifier required");
  if (env.length)
    return { eventId: id, status: "rejected", reason: "invalid_envelope", errors: env };
  const s = schemas.get(String(ev.eventName));
  if (!s)
    return strict
      ? {
          eventId: id,
          status: "quarantined",
          reason: "unknown_event",
          errors: [`eventName: no schema for ${String(ev.eventName)}`],
        }
      : { eventId: id, status: "accepted" };
  const errs = validateValue(s, ev.attributes ?? {}, "attributes");
  return errs.length
    ? { eventId: id, status: "quarantined", reason: "schema_violation", errors: errs }
    : { eventId: id, status: "accepted" };
}

export function loadSchemas(dir: string | undefined): Map<string, Schema> {
  const m = new Map<string, Schema>();
  if (!dir) return m;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".schema.json"))) {
    const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as Schema;
    if (s.title) m.set(s.title, s);
  }
  return m;
}

/**
 * A fixtures file (`--fixtures`), YAML or JSON: the dev edge's own map, or a recorded fixture
 * (`bivrotha events record`, told apart by its `version` and `recordedAt`), which is converted.
 */
export function loadFixtures(file: string): Fixtures {
  const v = parseText(readFileSync(file, "utf8"));
  return isRecorded(v) ? fromRecorded(v) : checkFixtures(v, file);
}

/**
 * `dev replay <fixture.json> [--port 8787]`: posts a recorded fixture's events, oldest first, to
 * the local edge (`bivrotha dev` must be running) and prints what it answered.
 */
export async function replay(e: Env): Promise<number> {
  const file = e.args.pos[2];
  if (!file) throw usage("bivrotha dev replay <fixture.json> [--port 8787]");
  if (!existsSync(file)) throw new CliError(`no file ${file}`, EXIT.USAGE);
  const v = parseText(readFileSync(file, "utf8"));
  if (!isRecorded(v))
    throw new CliError(
      `${file}: not a recorded fixture (version and recordedAt are missing)`,
      EXIT.USAGE,
    );
  const url = `http://127.0.0.1:${Number(str(e.args, "--port") ?? 8787)}/v1/batch`;
  const r = await e.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events: replayEnvelopes(v) }),
  });
  const body = (await r.json().catch(() => ({}))) as { accepted?: number };
  if (!r.ok) throw new CliError(`replay: HTTP ${r.status} from ${url}`, EXIT.UNAVAILABLE);
  e.io.out(`${JSON.stringify({ sent: v.events.length, accepted: body.accepted ?? 0 })}\n`);
  return 0;
}

/** The config file's `flags`, `sdkConfig` and `schemas` blocks: defaults under the fixtures file. */
export async function loadDevConfig(
  file: string,
): Promise<DevConfig & { schemas: Map<string, Schema> }> {
  let raw: Record<string, unknown>;
  try {
    // no secret is needed to serve flags and schemas: an unset ${env:NAME} reads as empty
    const environ = new Proxy(process.env, { get: (t, k) => t[String(k)] ?? "" });
    raw = await loadRaw(file, { environ });
  } catch {
    // a reference that cannot be resolved offline (a missing file, a vault): the file as written
    raw = parseText(readFileSync(file, "utf8"));
  }
  const schemas = new Map<string, Schema>();
  for (const it of Array.isArray(raw.schemas) ? raw.schemas : []) {
    const s = it as { name?: unknown; jsonSchema?: unknown } | null;
    if (typeof s?.name === "string" && s.jsonSchema && typeof s.jsonSchema === "object")
      schemas.set(s.name, s.jsonSchema as Schema);
  }
  return { ...configDefaults(raw), schemas };
}

const mtime = (file: string | undefined): number => {
  try {
    return file ? statSync(file).mtimeMs : 0;
  } catch {
    return 0;
  }
};
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * `dev [--port 8787] [--schemas dir] [--strict] [--fixtures dev.yaml] [--config bivrotha.yaml]
 * [--record out.ndjson] [--record-fixtures dev.yaml]`: a local edge (CLI-14, DX-59). It answers
 * every route the SDKs call, from the fixtures file and this session. No network, no test property.
 * `--fixtures` also takes a recorded fixture (DX-96); `dev replay <fixture.json>` posts its events.
 */
export async function dev(e: Env): Promise<number> {
  if (e.args.pos[1] === "replay") return replay(e);
  const port = Number(str(e.args, "--port") ?? 8787);
  const dir = str(e.args, "--schemas") ?? (safeExists("schemas") ? "schemas" : undefined);
  const strict = e.args.flags.has("--strict");
  const fixturesFile = str(e.args, "--fixtures") ?? ["dev.yaml", "dev.json"].find(existsSync);
  const configFile =
    str(e.args, "--config") ?? (existsSync("bivrotha.yaml") ? "bivrotha.yaml" : undefined);
  for (const [flag, file] of [
    ["--fixtures", fixturesFile],
    ["--config", configFile],
  ] as const)
    if (file && !existsSync(file)) throw new CliError(`${flag}: no file ${file}`, EXIT.USAGE);
  const record = str(e.args, "--record");
  const recordFixtures = str(e.args, "--record-fixtures");
  const json = e.args.flags.has("--json");

  let config: DevConfig & { schemas: Map<string, Schema> } = configFile
    ? await loadDevConfig(configFile)
    : { flags: [], schemas: new Map() };
  let dirSchemas = loadSchemas(dir);
  // schema files win over the config file's `schemas` block
  let schemas = new Map<string, Schema>([...config.schemas, ...dirSchemas]);
  const opts: DevOptions = {
    fixtures: fixturesFile ? loadFixtures(fixturesFile) : {},
    config,
    version: VERSION,
    check: (ev) => checkEvent(ev, schemas, strict),
    info: () => ({ schemas: schemas.size }),
    record: record ? (ev) => appendFileSync(record, `${JSON.stringify(ev)}\n`) : undefined,
    log(r, ev) {
      if (json) return e.io.out(`${JSON.stringify({ ...r, event: ev })}\n`);
      e.io.out(
        `${new Date().toISOString().slice(11, 19)}  ${r.status.padEnd(11)} ${String(ev.eventName ?? "?").padEnd(24)} ${JSON.stringify(ev.attributes ?? {})}\n`,
      );
      for (const x of r.errors ?? []) e.io.out(`            ${x}\n`);
    },
  };
  const edge = createDevEdge(opts);
  const streams = new Map<ServerResponse, unknown>();
  const server = createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const dec = new TextDecoder();
      const body = chunks.map((c) => dec.decode(c, { stream: true })).join("") + dec.decode();
      const out = edge.handle({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body,
      });
      res.writeHead(out.status, out.headers);
      const sse = out.sse;
      if (!sse) return res.end(out.body);
      // an event stream: the current state now, then whatever changes, until the client leaves
      res.write(`: bivrotha dev\n\n${edge.poll(sse)}`);
      const timer = setInterval(() => {
        const next = edge.poll(sse);
        if (next) res.write(next);
      }, 1000);
      streams.set(res, timer);
      req.on("close", () => {
        clearInterval(timer);
        streams.delete(res);
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      e.io.err(
        `bivrotha dev edge on http://127.0.0.1:${port} (${schemas.size} schema(s)${dir ? ` from ${dir}` : ""}${strict ? ", strict" : ""})\n`,
      );
      if (fixturesFile) e.io.err(`fixtures: ${fixturesFile}\n`);
      if (configFile)
        e.io.err(`config: ${configFile} (${config.flags.length} flag(s) as defaults)\n`);
      if (record) e.io.err(`recording received events to ${record}\n`);
      e.io.err(
        `point an SDK at it: endpoint "http://127.0.0.1:${port}" (any property id and secret are accepted)\n`,
      );
      e.io.err("schemas, fixtures and config reload every 2s; Ctrl-C to stop.\n");
    });
    let seenFixtures = mtime(fixturesFile);
    let seenConfig = mtime(configFile);
    // Polling, not fs.watch: watch is unreliable on network and container filesystems.
    const reload = async () => {
      try {
        if (fixturesFile && mtime(fixturesFile) !== seenFixtures) {
          seenFixtures = mtime(fixturesFile);
          opts.fixtures = loadFixtures(fixturesFile);
          e.io.err(`reloaded ${fixturesFile}\n`);
        }
        if (configFile && mtime(configFile) !== seenConfig) {
          seenConfig = mtime(configFile);
          config = await loadDevConfig(configFile);
          opts.config = config;
          e.io.err(`reloaded ${configFile}\n`);
        }
        dirSchemas = loadSchemas(dir);
        schemas = new Map([...config.schemas, ...dirSchemas]);
      } catch (err) {
        // keep serving what was loaded last
        e.io.err(`reload failed: ${msg(err)}\n`);
      }
    };
    const timer = dir || fixturesFile || configFile ? setInterval(() => void reload(), 2000) : 0;
    process.on("SIGINT", () => {
      clearInterval(timer);
      for (const [res, t] of streams) {
        clearInterval(t);
        res.end();
      }
      server.close();
      if (recordFixtures) {
        const snap = edge.snapshot();
        writeFileSync(
          recordFixtures,
          recordFixtures.endsWith(".json")
            ? `${JSON.stringify(snap, null, 2)}\n`
            : stringifyYaml(snap),
        );
        e.io.err(`wrote this session's state to ${recordFixtures}\n`);
      }
      resolve(0);
    });
  });
}

function safeExists(p: string): boolean {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

export const command: Command = {
  names: ["dev"],
  when: (a) => a.pos[1] !== "seed" && a.pos[1] !== "fixture",
  run: dev,
};
