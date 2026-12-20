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
  meter: "activation_calls",
  groupBy: ["key"],
  from: "2026-12-01",
  to: "2026-12-19",
  total: 40,
  source: "edge",
  truncated: false,
  rows: [
    { key: { id: "k1", name: "web", prefix: "bvk_a" }, amount: 30 },
    { key: { id: "k2", name: "jobs", prefix: "bvk_b" }, amount: 10 },
  ],
};

function cli(text: string, type = "application/json") {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? type : null) },
      text: async () => text,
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

describe("billing usage (OP-44)", () => {
  it("asks GET /billing/usage with the meter, the grouping and the range", async () => {
    const c = cli(JSON.stringify(ANSWER));
    const code = await c.bv([
      "billing",
      "usage",
      "--meter=activation_calls",
      "--group-by=key",
      "--from=2026-12-01",
      "--to=2026-12-19",
      "-o",
      "json",
    ]);
    expect(code).toBe(EXIT.OK);
    const url = new URL(c.calls[0] ?? "");
    expect(url.pathname).toBe("/api/v1/billing/usage");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      meter: "activation_calls",
      groupBy: "key",
      from: "2026-12-01",
      to: "2026-12-19",
      orgId: "o1",
    });
    expect(JSON.parse(c.out.join(""))).toMatchObject({ total: 40 });
  });

  it("prints the server's CSV unchanged with --csv", async () => {
    const csv = "key.id,key.name,amount\r\nk1,web,30\r\n";
    const c = cli(csv, "text/csv");
    const code = await c.bv([
      "billing",
      "usage",
      "--meter=activation_calls",
      "--group-by=key",
      "--csv",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(new URL(c.calls[0] ?? "").searchParams.get("format")).toBe("csv");
    expect(c.out.join("")).toBe(csv);
  });

  it("needs --meter, and plain `billing` is still the plan resource", async () => {
    const c = cli("{}");
    expect(await c.bv(["billing", "usage"])).toBe(EXIT.USAGE);
    expect(c.calls).toEqual([]);
    await c.bv(["billing", "list", "-o", "json"]);
    expect(new URL(c.calls[0] ?? "").pathname).toBe("/api/v1/billing");
  });
});
