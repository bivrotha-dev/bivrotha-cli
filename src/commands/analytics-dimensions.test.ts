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
const calls: { method: string; url: string; body?: unknown }[] = [];
const f = (async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ dimensions: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_ORG: "00000000-0000-0000-0000-000000000001",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const last = () => calls.at(-1) as (typeof calls)[number];

describe("analytics dimensions (AJ-92: the plan's spelling of `dimensions`)", () => {
  it("lists, sets and backfills exactly as `dimensions` does", async () => {
    expect(await bv(["analytics", "dimensions", "list"])).toBe(EXIT.OK);
    expect(last().method).toBe("GET");
    expect(last().url).toContain("/analytics/dimensions");

    expect(await bv(["analytics", "dimensions", "set", "item.category@purchase", "plan"])).toBe(
      EXIT.OK,
    );
    expect(last().method).toBe("PUT");
    expect(last().body).toMatchObject({
      dimensions: [
        { event: "purchase", path: "item.category" },
        { event: "*", path: "plan" },
      ],
    });

    expect(await bv(["analytics", "dimensions", "backfill", "plan", "--from", "2026-12-01"])).toBe(
      EXIT.OK,
    );
    expect(last().method).toBe("POST");
    expect(last().url).toContain("/analytics/dimensions/backfill");
    expect(last().body).toMatchObject({ event: "*", path: "plan", from: "2026-12-01" });
  });

  it("asks for usage on a missing word, and `dimensions` still works", async () => {
    expect(await bv(["analytics", "dimensions"])).toBe(EXIT.USAGE);
    expect(await bv(["analytics", "dimensions", "set"])).toBe(EXIT.USAGE);
    expect(await bv(["dimensions", "list"])).toBe(EXIT.OK);
  });
});
