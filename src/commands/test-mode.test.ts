import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { resolveCtx } from "../ctx.ts";
import { checkEvent } from "./dev.ts";
import { createDevEdge } from "./dev-edge.ts";

const reply = (body: unknown) =>
  ({
    ok: true,
    status: 202,
    headers: { get: () => "application/json" },
    text: async () => JSON.stringify(body),
  }) as unknown;

function send(argv: string[], env: Record<string, string> = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return reply({ accepted: 0, test: 1 });
  }) as unknown as typeof fetch;
  const out: string[] = [];
  const done = run(
    argv,
    { out: (s: string) => void out.push(s), err: () => {} },
    {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_PROPERTY_ID: "p1",
        BIVROTHA_API_KEY: "bvk_x",
        ...env,
      },
      secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    },
  );
  return { calls, done };
}

describe("test mode (DX-94)", () => {
  it("--test sends X-Bivrotha-Test: 1 on events send", async () => {
    const r = send(["events", "send", "item_viewed", "--test", "--json"]);
    expect(await r.done).toBe(0);
    expect(r.calls[0]?.headers["x-bivrotha-test"]).toBe("1");
  });

  it("BIVROTHA_TEST=1 does the same for every edge command", async () => {
    const r = send(["events", "send", "item_viewed", "--json"], { BIVROTHA_TEST: "1" });
    expect(await r.done).toBe(0);
    expect(r.calls[0]?.headers["x-bivrotha-test"]).toBe("1");
  });

  it("sends no marker by default, and --test=0 beats the environment", async () => {
    const plain = send(["events", "send", "item_viewed", "--json"]);
    await plain.done;
    expect(plain.calls[0]?.headers["x-bivrotha-test"]).toBeUndefined();
    const off = send(["events", "send", "item_viewed", "--test=0", "--json"], {
      BIVROTHA_TEST: "1",
    });
    await off.done;
    expect(off.calls[0]?.headers["x-bivrotha-test"]).toBeUndefined();
  });

  it("resolveCtx reads the flag and the variable", () => {
    expect(resolveCtx(parseArgs(["--test"]), {}, { profiles: {} }).test).toBe(true);
    expect(resolveCtx(parseArgs([]), { BIVROTHA_TEST: "true" }, { profiles: {} }).test).toBe(true);
    expect(resolveCtx(parseArgs([]), {}, { profiles: {} }).test).toBe(false);
  });
});

describe("bivrotha dev echoes the marker", () => {
  const edge = createDevEdge({
    fixtures: {},
    config: { flags: [] },
    check: (ev) => checkEvent(ev, new Map(), false),
    record: () => {},
  });
  it("answers Bivrotha-Test: 1 for ?test=1 and for the header, and not otherwise", () => {
    const get = (url: string, headers?: Record<string, string>) =>
      edge.handle({ method: "GET", url, headers }).headers["bivrotha-test"];
    expect(get("/v1/status?test=1")).toBe("1");
    expect(get("/v1/status", { "x-bivrotha-test": "1" })).toBe("1");
    expect(get("/v1/status")).toBeUndefined();
  });
});

describe("--test-mode on|off on properties and keys (DX-7)", () => {
  const go = async (argv: string[]) => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const f = (async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({
        url,
        ...(init?.method ? { method: init.method } : {}),
        ...(init?.body ? { body: init.body } : {}),
      });
      return reply({ id: "x", testMode: true });
    }) as unknown as typeof fetch;
    const code = await run(
      argv,
      { out: () => {}, err: () => {} },
      {
        env: {
          BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
          CI: "1",
          BIVROTHA_TOKEN: "t",
          BIVROTHA_ORG: "o1",
        },
        secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
        tty: false,
        fetch: f,
      },
    );
    return { code, calls };
  };

  it("properties update <id> --test-mode on sends testMode: true", async () => {
    const r = await go(["properties", "update", "p1", "--test-mode", "on", "--json"]);
    expect(r.code).toBe(0);
    expect(r.calls[0]?.url).toContain("/api/v1/properties/p1");
    expect(JSON.parse(r.calls[0]?.body ?? "{}")).toEqual({ testMode: true });
  });

  it("keys update <id> --test-mode off sends testMode: false as a PATCH", async () => {
    const r = await go(["keys", "update", "k1", "--test-mode", "off", "--json"]);
    expect(r.code).toBe(0);
    expect(r.calls[0]?.method).toBe("PATCH");
    expect(JSON.parse(r.calls[0]?.body ?? "{}")).toEqual({ testMode: false });
  });

  it("anything but on or off is a usage error", async () => {
    const r = await go(["keys", "update", "k1", "--test-mode", "maybe"]);
    expect(r.code).toBe(2);
    expect(r.calls).toHaveLength(0);
  });
});
