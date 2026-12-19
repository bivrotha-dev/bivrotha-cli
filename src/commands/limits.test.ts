import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { routesCell } from "./limits.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};
const BODY = {
  meters: [
    {
      meter: "activation_calls",
      label: "Lookups and recommendations",
      billed: true,
      routes: [
        { method: "post", path: "/v1/profiles/lookup", units: "per_subject", blockedAtCap: true },
        { method: "get", path: "/v1/profiles/{subject}", units: 1, blockedAtCap: true },
      ],
    },
    { meter: "segment_evals", label: "Segment evaluations", billed: false, deprecated: true, routes: [] },
  ],
  freeRoutes: [],
};

function cli(status = 200) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    const text = JSON.stringify(BODY);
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
  it("prints one row per meter with its routes, without a token", async () => {
    const c = cli();
    expect(await c.bv(["limits", "-o", "json"])).toBe(EXIT.OK);
    expect(c.calls[0]).toMatch(/\/api\/v1\/limits$/);
    const rows = JSON.parse(c.out.join(""));
    expect(rows[0]).toMatchObject({
      meter: "activation_calls",
      billed: true,
      routes: "POST /v1/profiles/lookup (per_subject)*; GET /v1/profiles/{subject} (1)*",
    });
    expect(rows[1]).toMatchObject({ meter: "segment_evals", deprecated: true, routes: "none" });
  });

  it("renders a route cell", () => {
    expect(routesCell([{ method: "get", path: "/v1/x", units: 1, blockedAtCap: false }])).toBe(
      "GET /v1/x (1)",
    );
  });

  it("exits non-zero when the document cannot be read", async () => {
    const c = cli(503);
    expect(await c.bv(["limits"])).not.toBe(EXIT.OK);
  });
});
