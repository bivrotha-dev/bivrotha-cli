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

type Call = { method: string; path: string; body: Record<string, unknown> | undefined };

/** Records each call and answers every one with `answer`. */
function fake(answer: unknown) {
  const calls: Call[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      path: new URL(url).pathname,
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    const text = JSON.stringify(answer);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const bv = async (argv: string[], f: typeof fetch, extraEnv: Record<string, string> = {}) => {
  const err: string[] = [];
  const code = await run(
    argv,
    { out: () => undefined, err: (s: string) => void err.push(s) },
    {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", ...extraEnv },
      secrets: mem(),
      tty: false,
      fetch: f,
    },
  );
  return { code, err: err.join("") };
};

describe("events delete flags (EV-102, EV-103)", () => {
  it("--order-id and --import-id with --async post a job to /events/delete", async () => {
    const { f, calls } = fake({ jobId: "j9", status: "queued", matched: 3 });
    const r = await bv(
      ["events", "delete", "--order-id", "o9", "--async", "--json", "--token", "t"],
      f,
    );
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/events/delete",
      body: { orderId: "o9", async: true },
    });
    expect(r.err).toContain("bivrotha jobs get j9");
    const r2 = await bv(
      ["events", "delete", "--import-id", "imp1", "--async", "--json", "--token", "t"],
      f,
    );
    expect(r2.code).toBe(EXIT.OK);
    expect(calls[1]?.body).toMatchObject({ importId: "imp1", async: true });
  });

  it("--attr pairs go in the body and need a narrowing filter", async () => {
    const { f, calls } = fake({ matched: 1, deleted: 1 });
    const ok = await bv(
      ["events", "delete", "--subject", "u1", "--attr", "coupon=SPRING", "--json", "--token", "t"],
      f,
    );
    expect(ok.code).toBe(EXIT.OK);
    expect(calls[0]?.body).toMatchObject({ subject: "u1", attr: { coupon: "SPRING" } });
    const bad = await bv(["events", "delete", "--attr", "coupon=SPRING", "--token", "t"], f);
    expect(bad.code).toBe(EXIT.USAGE);
  });

  it("--via-edge deletes by order through the edge with the property secret", async () => {
    const { f, calls } = fake({ matched: 2, deleted: 2 });
    const env = { BIVROTHA_PROPERTY_ID: "p1", BIVROTHA_API_KEY: "bvk_s" };
    const r = await bv(["events", "delete", "--via-edge", "--order-id", "o9", "--json"], f, env);
    expect(r.code).toBe(EXIT.OK);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/events/delete",
      body: { orderId: "o9" },
    });
    const one = await bv(
      ["events", "delete", "--via-edge", "--event-id", "e1", "--dry-run", "--json"],
      f,
      env,
    );
    expect(one.code).toBe(EXIT.OK);
    expect(calls[1]).toMatchObject({ method: "DELETE", path: "/v1/events/e1" });
    const sel = await bv(["events", "delete", "--via-edge", "--subject", "u1"], f, env);
    expect(sel.code).toBe(EXIT.USAGE);
  });
});
