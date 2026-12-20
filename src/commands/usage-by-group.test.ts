import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const ANSWER = {
  from: "2026-12-01",
  to: "2026-12-19",
  total: 100,
  rows: [{ groupId: "store-b", events: 60, lookups: 5, segmentEvals: 0, eventShare: 0.6 }],
};

function cli() {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(ANSWER),
    };
  };
  const out: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: () => undefined };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_TOKEN: "t",
        BIVROTHA_ORG: "o1",
      },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out };
}

describe("usage --by group (MK-16)", () => {
  it("asks GET /usage with groupBy=group and the range", async () => {
    const c = cli();
    const code = await c.bv([
      "usage",
      "--by=group",
      "--from=2026-12-01",
      "--to=2026-12-19",
      "--limit=5",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    const url = new URL(c.calls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/usage");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      groupBy: "group",
      from: "2026-12-01",
      to: "2026-12-19",
      limit: "5",
      orgId: "o1",
    });
    expect(JSON.parse(c.out.join(""))).toMatchObject({ total: 100 });
  });

  it("refuses a limit that is not a number before calling", async () => {
    const c = cli();
    expect(await c.bv(["usage", "--by=group", "--limit=lots"])).toBe(EXIT.USAGE);
    expect(c.calls).toEqual([]);
  });
});
