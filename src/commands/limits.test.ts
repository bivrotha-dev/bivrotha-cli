import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { HELP, run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const BODY = {
  maxBatchEvents: 100,
  rateLimits: {
    algorithm: "token_bucket",
    perReplica: true,
    buckets: [
      {
        scope: "property",
        keyedBy: "property",
        ratePerSecond: 200,
        burst: 400,
        appliesTo: "every call; all keys of a property share it",
      },
      {
        scope: "ip",
        keyedBy: "client address",
        ratePerSecond: 200,
        burst: 400,
        appliesTo: "public-key calls only",
      },
    ],
  },
};

function cli(status = 200, body: unknown = BODY) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    const text = JSON.stringify(body);
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => text };
  };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  const bv = (argv: string[]) =>
    run(argv, io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets,
      tty: false,
      fetch: f as unknown as typeof fetch,
    });
  return { bv, calls, out, err };
}

describe("limits", () => {
  it("prints the edge's buckets as a table without a login", async () => {
    const c = cli();
    expect(await c.bv(["limits"])).toBe(EXIT.OK);
    expect(c.calls).toEqual(["https://edge.bivrotha.com/v1/limits"]);
    const text = c.out.join("");
    expect(text).toMatch(/SCOPE\s+KEYEDBY\s+RATEPERSECOND\s+BURST\s+APPLIESTO/);
    expect(text).toMatch(/property\s+property\s+200\s+400/);
    expect(text).toMatch(/ip\s+client address\s+200\s+400/);
  });

  it("-o json carries the whole rateLimits object; --edge picks the host", async () => {
    const c = cli();
    expect(await c.bv(["limits", "--edge", "http://edge.test", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls).toEqual(["http://edge.test/v1/limits"]);
    const j = JSON.parse(c.out.join(""));
    expect(j.rateLimits.algorithm).toBe("token_bucket");
    expect(j.items).toHaveLength(2);
  });

  it("fails when the edge lists no buckets (an old edge)", async () => {
    const c = cli(200, { maxBatchEvents: 100 });
    expect(await c.bv(["limits"])).toBe(EXIT.UNAVAILABLE);
    expect(c.err.join("")).toContain("no rate-limit buckets");
  });

  it("is listed in the help and has its own help text", async () => {
    expect(HELP).toMatch(/\n {2}limits +the edge's rate-limit buckets/);
    const c = cli();
    expect(await c.bv(["limits", "--help"])).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("bivrotha limits");
    expect(c.calls).toHaveLength(0);
  });
});
