import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};

const FILE = Buffer.from("gzip bytes stand-in");
const SUM = createHash("sha256").update(FILE).digest("hex");
const view = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "x1",
  status,
  parts: [],
  ...extra,
});
const part = (sha256 = SUM) => ({
  name: "events-0001.ndjson.gz",
  table: "events",
  sha256,
  url: "https://files.example/events-0001?sig=1",
});

/** Answers each "METHOD /path" with its queued responses in order (the last repeats); part URLs return FILE. */
function fakeFetch(routes: Record<string, [number, unknown][]>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith("https://files.example"))
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => FILE.buffer.slice(FILE.byteOffset, FILE.byteOffset + FILE.length),
      };
    const queue = routes[`${method} ${new URL(url).pathname}`] ?? [];
    const [status, body] = (queue.length > 1 ? queue.shift() : queue[0]) ?? [
      404,
      { error: "not_found" },
    ];
    const text = JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const deps = {
  env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
  secrets: mem(),
  tty: false,
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t"], out.io, { ...deps, fetch: f });

describe("account export", () => {
  it("queues an export from the flags and prints it", async () => {
    const { f, calls } = fakeFetch({ "POST /api/v1/account/exports": [[202, view("queued")]] });
    const o = io();
    const code = await bv(
      [
        "account",
        "export",
        "--scope=config",
        "--tables=properties, segments",
        "--since",
        "2026-12-01T00:00:00Z",
        "--to",
        "c1",
        "--prefix=backup",
        "--schedule=7200",
        "--json",
      ],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      scope: "config",
      tables: ["properties", "segments"],
      since: "2026-12-01T00:00:00Z",
      connectionId: "c1",
      prefix: "backup",
      schedule: { intervalSeconds: 7200 },
    });
    expect(JSON.parse(o.o.join(""))).toMatchObject({ id: "x1", status: "queued" });
    expect(await bv(["account", "export", "--schedule=soon"], f)).toBe(EXIT.USAGE);
  });

  it("--wait polls until it is done; failed and slow exports exit 1 and 6", async () => {
    const ok = fakeFetch({
      "POST /api/v1/account/exports": [[202, view("queued")]],
      "GET /api/v1/account/exports/x1": [
        [200, view("running")],
        [200, view("done")],
      ],
    });
    expect(await bv(["account", "export", "--wait", "--interval", "0.001"], ok.f)).toBe(EXIT.OK);
    expect(ok.calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
    const bad = fakeFetch({
      "POST /api/v1/account/exports": [[202, view("queued")]],
      "GET /api/v1/account/exports/x1": [[200, view("failed", { error: "table events: boom" })]],
    });
    const o = io();
    expect(await bv(["account", "export", "--wait", "--interval", "0.001"], bad.f, o)).toBe(
      EXIT.ERROR,
    );
    expect(o.e.join("")).toContain("export x1 failed: table events: boom");
    const slow = fakeFetch({
      "POST /api/v1/account/exports": [[202, view("queued")]],
      "GET /api/v1/account/exports/x1": [[200, view("running")]],
    });
    expect(
      await bv(["account", "export", "--wait", "--timeout", "0.01", "--interval", "0.001"], slow.f),
    ).toBe(EXIT.UNAVAILABLE);
  });

  it("--out downloads each part, verifies its sha256 and writes export.json", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "bv-export-")), "out");
    const { f } = fakeFetch({
      "POST /api/v1/account/exports": [[202, view("queued")]],
      "GET /api/v1/account/exports/x1": [[200, view("done", { parts: [part()] })]],
    });
    expect(await bv(["account", "export", "--out", dir, "--interval", "0.001"], f)).toBe(EXIT.OK);
    expect(readdirSync(dir).sort()).toEqual(["events-0001.ndjson.gz", "export.json"]);
    expect(readFileSync(join(dir, "events-0001.ndjson.gz")).equals(FILE)).toBe(true);
    expect(readFileSync(join(dir, "export.json"), "utf8")).not.toContain("sig=1");
  });

  it("--out refuses a part whose checksum differs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-export-"));
    const { f } = fakeFetch({
      "POST /api/v1/account/exports": [[202, view("queued")]],
      "GET /api/v1/account/exports/x1": [[200, view("done", { parts: [part("00".repeat(32))] })]],
    });
    const o = io();
    expect(await bv(["account", "export", "--out", dir, "--interval", "0.001"], f, o)).toBe(
      EXIT.ERROR,
    );
    expect(o.e.join("")).toContain("sha256");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("schema, list, get and cancel call their routes", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/account/export/schema": [[200, { tables: ["events"] }]],
      "GET /api/v1/account/exports": [[200, { items: [] }]],
      "GET /api/v1/account/exports/x1": [[200, view("done")]],
      "DELETE /api/v1/account/exports/x1": [[200, view("cancelled")]],
    });
    expect(await bv(["account", "export", "schema", "--scope=data", "--json"], f)).toBe(EXIT.OK);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("scope")).toBe("data");
    expect(await bv(["account", "exports", "list", "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["account", "exports", "get", "x1", "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["account", "exports", "cancel", "x1", "--json"], f)).toBe(EXIT.OK);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /api/v1/account/export/schema",
      "GET /api/v1/account/exports",
      "GET /api/v1/account/exports/x1",
      "DELETE /api/v1/account/exports/x1",
    ]);
    expect(await bv(["account", "exports", "get"], f)).toBe(EXIT.USAGE);
    expect(await bv(["account", "nope"], f)).toBe(EXIT.USAGE);
  });
});
