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
type Call = { method: string; url: string; body?: unknown };
const calls: Call[] = [];
type Init = { method?: string; body?: string };
const f = (async (url: string, init?: Init) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ plans: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("billing update and estimate (OP-51, OP-49)", () => {
  it("update posts the plan, the interval, the packs and the trial", async () => {
    calls.length = 0;
    const data = JSON.stringify({ plan: "growth", interval: "year", addons: { events_5m: 1 } });
    expect(await bv(["billing", "update", "--data", data])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toMatch(/\/api\/v1\/billing(\?|$)/);
    expect(calls[0]?.body).toEqual(JSON.parse(data));
    calls.length = 0;
    expect(await bv(["billing", "update", "--data", '{"plan":"growth","trial":true}'])).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.body).toEqual({ plan: "growth", trial: true });
  });

  it("update --dry-run asks for a preview", async () => {
    calls.length = 0;
    expect(await bv(["billing", "update", "--data", '{"plan":"business"}', "--dry-run"])).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.url).toContain("dryRun=1");
  });

  it("estimate posts the volumes it was given, as numbers", async () => {
    calls.length = 0;
    expect(await bv(["billing", "estimate", "--events", "8000000", "--lookups", "500_000"])).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain("/api/v1/billing/estimate");
    expect(calls[0]?.body).toEqual({ events: 8_000_000, lookups: 500_000 });
  });

  it("estimate refuses a volume that is not a whole number and sends nothing", async () => {
    calls.length = 0;
    expect(await bv(["billing", "estimate", "--events", "lots"])).toBe(EXIT.USAGE);
    expect(await bv(["billing", "estimate", "--profiles", "1.5"])).toBe(EXIT.USAGE);
    expect(calls).toHaveLength(0);
  });

  it("the plain billing words still read", async () => {
    calls.length = 0;
    expect(await bv(["billing", "list"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
  });
});
