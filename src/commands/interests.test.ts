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

describe("interests", () => {
  it("aliases set sends kind, from and to", async () => {
    const bodies: unknown[] = [];
    const { f } = fakeFetch({
      "PUT /api/v1/interests/aliases": [[200, { kind: "brand", to: "nike", from: ["nike sb"] }]],
    });
    const wrapped = (async (u: string, init?: { method?: string; body?: string }) => {
      if (init?.body) bodies.push(JSON.parse(init.body));
      return (f as unknown as (u: string, i?: unknown) => Promise<Response>)(u, init);
    }) as unknown as typeof fetch;
    const set = ["interests", "aliases", "set", "brand", "nike", "nike sb", "Nike Inc.", "--json"];
    expect(await bv(set, wrapped)).toBe(EXIT.OK);
    expect(bodies).toEqual([{ kind: "brand", from: ["nike sb", "Nike Inc."], to: "nike" }]);
    expect(await bv(["interests", "aliases", "set", "brand", "nike"], wrapped)).toBe(EXIT.USAGE);
  });

  it("aliases list filters and rm names the spelling", async () => {
    const { f, calls } = fakeFetch({
      "GET /api/v1/interests/aliases": [[200, { items: [], total: 0, nextCursor: null }]],
      "DELETE /api/v1/interests/aliases": [[200, { kind: "brand", from: "nike sb", to: "nike" }]],
    });
    expect(
      await bv(["interests", "aliases", "list", "--kind=brand", "--search", "nike", "--json"], f),
    ).toBe(EXIT.OK);
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("kind"), q.get("search")]).toEqual(["brand", "nike"]);
    expect(await bv(["interests", "aliases", "rm", "brand", "Nike SB", "--json"], f)).toBe(EXIT.OK);
    const d = new URL(calls[1]?.url ?? "").searchParams;
    expect([calls[1]?.method, d.get("kind"), d.get("from")]).toEqual([
      "DELETE",
      "brand",
      "Nike SB",
    ]);
  });

  it("aliases apply --wait follows the job to the end", async () => {
    const j = (status: string) => ({ jobId: "j1", id: "j1", status });
    const { f, calls } = fakeFetch({
      "POST /api/v1/interests/aliases/apply": [[202, j("queued")]],
      "GET /api/v1/interests/aliases/apply/j1": [
        [200, j("running")],
        [200, j("succeeded")],
      ],
    });
    const o = io();
    expect(await bv(["interests", "aliases", "apply", "--wait", "--json"], f, o)).toBe(EXIT.OK);
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
    expect(JSON.parse(o.o.join(""))).toMatchObject({ status: "succeeded" });
  });

  it("normalize posts the values", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/interests/normalize": [[200, { items: [] }]],
    });
    expect(await bv(["interests", "normalize", "category", "Shoes > Running", "--json"], f)).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.method).toBe("POST");
    expect(await bv(["interests", "normalize", "category"], f)).toBe(EXIT.USAGE);
  });
});
