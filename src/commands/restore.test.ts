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

const ID = "5a6c1f3e-7b2a-4c4d-9e1f-2a3b4c5d6e7f";
const DEL = "0192f0a0-0000-7000-8000-0000000000d1";
const entry = (kind: string, body: Record<string, unknown>) => ({
  id: ID,
  kind,
  name: String(body.name),
  body,
});

/** Answers each "METHOD /path" with its response; anything else is a 404. */
function fakeFetch(routes: Record<string, [number, unknown]>) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(init.body) : undefined });
    const [status, body] = routes[`${method} ${new URL(url).pathname}`] ?? [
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

const AUDIENCE = { name: "lapsed", definition: { type: "event" }, purpose: "marketing" };

describe("restore", () => {
  it("creates the resource through its kind's create path, then clears the entry", async () => {
    const { f, calls } = fakeFetch({
      [`GET /api/v1/trash/${ID}`]: [200, entry("audiences", AUDIENCE)],
      "GET /api/v1/audiences": [200, { items: [] }],
      "POST /api/v1/audiences": [201, { id: "a2", ...AUDIENCE }],
      [`DELETE /api/v1/trash/${ID}`]: [200, { cleared: true }],
    });
    const o = io();
    expect(await bv(["restore", ID, "--json"], f, o)).toBe(EXIT.OK);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `GET /api/v1/trash/${ID}`,
      "GET /api/v1/audiences",
      "POST /api/v1/audiences",
      `DELETE /api/v1/trash/${ID}`,
    ]);
    expect(calls[2]?.body).toEqual(AUDIENCE);
    expect(JSON.parse(o.o.join(""))).toEqual({
      restored: { id: ID, kind: "audiences", name: "lapsed" },
    });
  });

  it("is also `trash restore <id>`, and --dry-run creates nothing", async () => {
    const { f, calls } = fakeFetch({
      [`GET /api/v1/trash/${ID}`]: [200, entry("audiences", AUDIENCE)],
      "GET /api/v1/audiences": [200, []],
    });
    const o = io();
    expect(await bv(["trash", "restore", ID, "--dry-run", "--json"], f, o)).toBe(EXIT.OK);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(JSON.parse(o.o.join(""))).toMatchObject({ dryRun: true, kind: "audiences" });
  });

  it("refuses a resource that exists again, and a kind the config file does not have", async () => {
    const same = fakeFetch({
      [`GET /api/v1/trash/${ID}`]: [200, entry("audiences", AUDIENCE)],
      "GET /api/v1/audiences": [200, { items: [{ id: "a9", name: "lapsed" }] }],
    });
    expect(await bv(["restore", ID], same.f)).toBe(EXIT.INVALID);
    expect(same.calls.some((c) => c.method === "POST")).toBe(false);
    const odd = fakeFetch({ [`GET /api/v1/trash/${ID}`]: [200, entry("webhooks", { name: "w" })] });
    expect(await bv(["restore", ID], odd.f)).toBe(EXIT.INVALID);
  });

  it("an unknown id is not found; a missing id is a usage error", async () => {
    const { f } = fakeFetch({});
    expect(await bv(["restore", ID], f)).toBe(EXIT.NOT_FOUND);
    expect(await bv(["restore"], f)).toBe(EXIT.USAGE);
  });
});

describe("trash and event restore", () => {
  it("lists the trash by kind and reads one entry", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/trash": [200, { items: [] }],
      [`GET /api/v1/trash/${ID}`]: [200, entry("audiences", AUDIENCE)],
    });
    expect(await bv(["trash", "ls", "--kind", "audiences"], f)).toBe(EXIT.OK);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("kind")).toBe("audiences");
    expect(await bv(["trash", "get", ID], f)).toBe(EXIT.OK);
  });

  it("events deletions lists and events restore posts the deletion id", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/events/deletions": [200, { items: [] }],
      "POST /api/v1/events/restore": [200, { restored: 3, skipped: 0, subjects: 1 }],
    });
    expect(await bv(["events", "deletions"], f)).toBe(EXIT.OK);
    expect(await bv(["events", "restore", DEL], f)).toBe(EXIT.OK);
    expect(calls[1]?.body).toEqual({ deletionId: DEL });
    expect(await bv(["events", "restore"], f)).toBe(EXIT.USAGE);
  });

  it("events delete --permanent sends permanent=1", async () => {
    const { f, calls } = fakeFetch({
      "DELETE /api/v1/events": [200, { deleted: 1, deletionId: DEL, restorableUntil: null }],
    });
    expect(await bv(["events", "delete", "--event-id", DEL, "--permanent"], f)).toBe(EXIT.OK);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("permanent")).toBe("1");
  });
});
