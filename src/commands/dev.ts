import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { str } from "../args.ts";
import type { Command } from "../command.ts";
import type { Schema } from "../schema.ts";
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
  status: "accepted" | "quarantined" | "rejected";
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

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "content-type, x-bivrotha-property, x-bivrotha-secret, x-bivrotha-key, authorization",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
};

/** `dev [--port 8787] [--schemas dir] [--strict]`: a local edge (CLI-14). No network, no test property. */
export function dev(e: Env): Promise<number> {
  const port = Number(str(e.args, "--port") ?? 8787);
  const dir = str(e.args, "--schemas") ?? (safeExists("schemas") ? "schemas" : undefined);
  const strict = e.args.flags.has("--strict");
  let schemas = loadSchemas(dir);
  const fates = new Map<string, Receipt>();
  const json = e.args.flags.has("--json");
  const log = (r: Receipt, ev: Record<string, unknown>) => {
    if (json) return e.io.out(`${JSON.stringify({ ...r, event: ev })}\n`);
    e.io.out(
      `${new Date().toISOString().slice(11, 19)}  ${r.status.padEnd(11)} ${String(ev.eventName ?? "?").padEnd(24)} ${JSON.stringify(ev.attributes ?? {})}\n`,
    );
    for (const x of r.errors ?? []) e.io.out(`            ${x}\n`);
  };
  const server = createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json", ...CORS });
        res.end(JSON.stringify(body));
      };
      const url = new URL(req.url ?? "/", "http://localhost");
      const m = req.method ?? "GET";
      if (m === "OPTIONS") return send(204, {});
      if (url.pathname === "/healthz")
        return send(200, { ok: true, mode: "dev", schemas: schemas.size });
      const got = /^\/v1\/events\/([^/]+)$/.exec(url.pathname);
      if (m === "GET" && got) {
        const f = fates.get(decodeURIComponent(got[1] ?? ""));
        return f
          ? send(200, f)
          : send(404, {
              error: { code: "not_found", message: "no event with that id in this dev session" },
            });
      }
      if (m === "POST" && /^\/v1\/(events|batch|identify|traits)$/.test(url.pathname)) {
        let body: unknown;
        try {
          const text = chunks.map((c) => new TextDecoder().decode(c)).join("");
          body = JSON.parse(text || "{}");
        } catch {
          return send(400, { error: { code: "invalid_json", message: "body is not JSON" } });
        }
        const b = body as Record<string, unknown>;
        const list = (Array.isArray(b.events) ? b.events : [b]) as Record<string, unknown>[];
        if (url.searchParams.get("dryRun") === "1")
          return send(200, {
            dryRun: true,
            receipts: list.map((ev) => checkEvent(ev, schemas, strict)),
          });
        const isEvent = url.pathname === "/v1/events" || url.pathname === "/v1/batch";
        const receipts = list.map((ev) => {
          const r = isEvent
            ? checkEvent(ev, schemas, strict)
            : ({ eventId: String(ev.eventId ?? ""), status: "accepted" } as Receipt);
          if (r.eventId) fates.set(r.eventId, r);
          log(r, isEvent ? ev : { eventName: url.pathname.slice(4), attributes: ev });
          return r;
        });
        const rejected = receipts.filter((r) => r.status === "rejected");
        if (list.length === 1 && rejected.length)
          return send(400, {
            error: {
              code: "invalid_envelope",
              message: rejected[0]?.errors?.join("; "),
              fields: rejected[0]?.errors,
            },
          });
        return send(202, {
          accepted: receipts.filter((r) => r.status === "accepted").length,
          receipts,
        });
      }
      send(404, { error: { code: "not_found", message: `dev edge has no ${m} ${url.pathname}` } });
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      e.io.err(
        `bivrotha dev edge on http://127.0.0.1:${port} (${schemas.size} schema(s)${dir ? ` from ${dir}` : ""}${strict ? ", strict" : ""})\n`,
      );
      e.io.err(
        `point an SDK at it: endpoint "http://127.0.0.1:${port}" (any property id and secret are accepted)\n`,
      );
      e.io.err("schemas reload every 2s; Ctrl-C to stop.\n");
    });
    let timer: unknown;
    process.on("SIGINT", () => {
      clearInterval(timer);
      server.close();
      resolve(0);
    });
    // Polling, not fs.watch: watch is unreliable on network and container filesystems.
    if (dir) {
      const reload = () => {
        try {
          schemas = loadSchemas(dir);
        } catch (err) {
          e.io.err(`schema reload failed: ${err instanceof Error ? err.message : err}\n`);
        }
      };
      timer = setInterval(reload, 2000);
    }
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

export const command: Command = { names: ["dev"], run: dev };
