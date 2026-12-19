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

/** Answers each "METHOD /path" with its queued responses in order (the last one repeats). */
function fakeFetch(routes: Record<string, [number, unknown][]>) {
  const calls: { method: string; url: string }[] = [];
  const f = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url });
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
const job = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "j1",
  kind: "events.import",
  status,
  ...extra,
});

describe("jobs", () => {
  it("list sends kind, status and the list flags", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/jobs": [[200, { items: [], nextCursor: null }]],
    });
    const code = await bv(
      ["jobs", "list", "--kind=events.import", "--status", "running", "--limit", "5", "--json"],
      f,
    );
    expect(code).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("kind"), q.get("status"), q.get("limit")]).toEqual([
      "events.import",
      "running",
      "5",
    ]);
  });

  it("get and cancel call the job routes", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/jobs/j1": [[200, job("running")]],
      "POST /api/v1/jobs/j1/cancel": [[200, job("cancelled")]],
    });
    const o = io();
    expect(await bv(["jobs", "get", "j1", "--json"], f, o)).toBe(EXIT.OK);
    expect(JSON.parse(o.o.join(""))).toMatchObject({ id: "j1", status: "running" });
    expect(await bv(["jobs", "cancel", "j1", "--json"], f)).toBe(EXIT.OK);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(await bv(["jobs", "get"], f)).toBe(EXIT.USAGE);
  });

  it("wait polls until the job has succeeded and prints it", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/jobs/j1": [
        [200, job("queued")],
        [200, job("running")],
        [200, job("succeeded", { result: { rows: 3 } })],
      ],
    });
    const o = io();
    expect(await bv(["jobs", "wait", "j1", "--interval", "0.001", "--json"], f, o)).toBe(EXIT.OK);
    expect(calls).toHaveLength(3);
    expect(JSON.parse(o.o.join(""))).toMatchObject({ status: "succeeded", result: { rows: 3 } });
  });

  it("wait exits 1 for a failed job and 6 at the timeout", async () => {
    const failed = fakeFetch({ "GET /api/v1/jobs/j1": [[200, job("failed", { error: "boom" })]] });
    const o = io();
    expect(await bv(["jobs", "wait", "j1"], failed.f, o)).toBe(EXIT.ERROR);
    expect(o.e.join("")).toContain("job j1 failed: boom");
    const slow = fakeFetch({ "GET /api/v1/jobs/j1": [[200, job("running")]] });
    expect(
      await bv(["jobs", "wait", "j1", "--timeout", "0.01", "--interval", "0.001"], slow.f),
    ).toBe(EXIT.UNAVAILABLE);
  });
});
