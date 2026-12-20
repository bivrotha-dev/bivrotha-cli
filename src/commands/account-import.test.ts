import { mkdtempSync, writeFileSync } from "node:fs";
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

const CONN = "b1c2d3e4-0000-4000-8000-000000000001";
const view = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "i1",
  status,
  ...extra,
});

/** Answers each "METHOD /path" with its queued responses in order (the last repeats). */
function fakeFetch(routes: Record<string, [number, unknown][]>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(init.body) : undefined });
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

describe("account import", () => {
  it("queues an import from a connection id and a prefix", async () => {
    const { f, calls } = fakeFetch({ "POST /api/v1/account/imports": [[202, view("queued")]] });
    const o = io();
    const code = await bv(
      ["account-import", `--from=${CONN}/backups/e1/`, "--config-only", "--json"],
      f,
      o,
    );
    expect(code).toBe(EXIT.OK);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      connectionId: CONN,
      prefix: "backups/e1",
      mode: { scope: "config" },
    });
    expect(JSON.parse(o.o.join(""))).toMatchObject({ id: "i1", status: "queued" });
  });

  it("is reached as `account import` and `account imports list`", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/account/imports": [[202, view("queued")]],
      "GET /api/v1/account/imports": [[200, { items: [] }]],
    });
    expect(await bv(["account", "import", `--from=${CONN}/bk/e1`], f)).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({ connectionId: CONN, prefix: "bk/e1" });
    expect(await bv(["account", "imports", "list"], f)).toBe(EXIT.OK);
    expect(calls[1]?.method).toBe("GET");
  });

  it("finds a connection by name, and takes a manifest URL as it is", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/warehouse/connections": [[200, { items: [{ id: CONN, name: "lake" }] }]],
      "POST /api/v1/account/imports": [[202, view("queued")]],
    });
    expect(await bv(["account-import", "--from=lake/bk/e1"], f)).toBe(EXIT.OK);
    expect(calls[1]?.body).toEqual({ connectionId: CONN, prefix: "bk/e1" });
    expect(await bv(["account-import", "--from=nope/bk/e1"], f)).toBe(EXIT.NOT_FOUND);
    expect(await bv(["account-import", "--from=https://files.example/bk/manifest.json"], f)).toBe(
      EXIT.OK,
    );
    expect(calls.at(-1)?.body).toEqual({ manifestUrl: "https://files.example/bk/manifest.json" });
  });

  it("--export-file sends the manifest URL and the URL of every part", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bv-import-"));
    const file = join(dir, "export.json");
    writeFileSync(
      file,
      JSON.stringify(
        view("done", {
          manifestUrl: "https://files.example/m?sig=1",
          parts: [{ name: "events-0001.ndjson.gz", url: "https://files.example/e?sig=2" }],
        }),
      ),
    );
    const { f, calls } = fakeFetch({ "POST /api/v1/account/imports": [[202, view("queued")]] });
    expect(await bv(["account-import", `--export-file=${file}`], f)).toBe(EXIT.OK);
    expect(calls[0]?.body).toEqual({
      manifestUrl: "https://files.example/m?sig=1",
      partUrls: { "events-0001.ndjson.gz": "https://files.example/e?sig=2" },
    });
    writeFileSync(join(dir, "none.json"), JSON.stringify(view("done")));
    expect(await bv(["account-import", `--export-file=${join(dir, "none.json")}`], f)).toBe(
      EXIT.ERROR,
    );
  });

  it("needs a source, and refuses --from together with --export-file", async () => {
    const { f, calls } = fakeFetch({});
    expect(await bv(["account-import"], f)).toBe(EXIT.USAGE);
    expect(await bv(["account-import", "--from=justaname"], f)).toBe(EXIT.USAGE);
    expect(await bv(["account-import", "--from=x/y", "--export-file=z"], f)).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });

  it("--wait polls until done and prints the credentials to create again", async () => {
    const needs = [{ table: "api_keys", columns: ["key_hash"], rows: 2 }];
    const ok = fakeFetch({
      "POST /api/v1/account/imports": [[202, view("queued")]],
      "GET /api/v1/account/imports/i1": [
        [200, view("running")],
        [200, view("done", { needsCredentials: needs })],
      ],
    });
    const o = io();
    expect(
      await bv(["account-import", `--from=${CONN}/bk`, "--wait", "--interval", "0.001"], ok.f, o),
    ).toBe(EXIT.OK);
    expect(ok.calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
    expect(o.e.join("")).toContain("create again: api_keys (key_hash): 2 row(s)");
    const bad = fakeFetch({
      "POST /api/v1/account/imports": [[202, view("queued")]],
      "GET /api/v1/account/imports/i1": [
        [200, view("failed", { error: "import failed: table segments: duplicate key" })],
      ],
    });
    const eo = io();
    expect(
      await bv(["account-import", `--from=${CONN}/bk`, "--wait", "--interval", "0.001"], bad.f, eo),
    ).toBe(EXIT.ERROR);
    expect(eo.e.join("")).toContain("import i1 failed: import failed: table segments");
    const slow = fakeFetch({
      "POST /api/v1/account/imports": [[202, view("queued")]],
      "GET /api/v1/account/imports/i1": [[200, view("running")]],
    });
    expect(
      await bv(
        [
          "account-import",
          `--from=${CONN}/bk`,
          "--wait",
          "--timeout",
          "0.01",
          "--interval",
          "0.001",
        ],
        slow.f,
      ),
    ).toBe(EXIT.UNAVAILABLE);
  });

  it("a refused import exits with the invalid code", async () => {
    const { f } = fakeFetch({
      "POST /api/v1/account/imports": [
        [409, { error: "org_not_empty", message: "has properties" }],
      ],
    });
    expect(await bv(["account-import", `--from=${CONN}/bk`], f)).toBe(EXIT.INVALID);
  });

  it("list, get and cancel call their routes", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/account/imports": [[200, { items: [] }]],
      "GET /api/v1/account/imports/i1": [[200, view("done")]],
      "DELETE /api/v1/account/imports/i1": [[200, view("cancelled")]],
    });
    expect(await bv(["account-imports", "list", "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["account-imports", "get", "i1", "--json"], f)).toBe(EXIT.OK);
    expect(await bv(["account-imports", "cancel", "i1", "--json"], f)).toBe(EXIT.OK);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /api/v1/account/imports",
      "GET /api/v1/account/imports/i1",
      "DELETE /api/v1/account/imports/i1",
    ]);
    expect(await bv(["account-imports", "get"], f)).toBe(EXIT.USAGE);
  });
});
