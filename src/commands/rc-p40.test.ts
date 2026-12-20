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
const calls: { method: string; url: string }[] = [];
const f = (async (url: string, init?: { method?: string }) => {
  calls.push({ method: init?.method ?? "GET", url });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ lines: [], answers: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_API_KEY: "bvk_x",
        BIVROTHA_PROPERTY_ID: "p",
      },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("recommend report (RC-84)", () => {
  it("reads GET /recommend/report with the slot, the dimensions and csv", async () => {
    calls.length = 0;
    expect(
      await bv(["recommend", "report", "--slot", "home", "--group-by", "day,fallback", "--csv"]),
    ).toBe(EXIT.OK);
    const u = new URL(String(calls.at(-1)?.url));
    expect(calls.at(-1)?.method).toBe("GET");
    expect(u.pathname).toBe("/api/v1/recommend/report");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      slot: "home",
      groupBy: "day,fallback",
      format: "csv",
      org: "o1",
    });
  });

  it("an unknown dimension or more than three are usage errors that call nothing", async () => {
    calls.length = 0;
    expect(await bv(["recommend", "report", "--group-by", "colour"])).toBe(EXIT.USAGE);
    expect(await bv(["recommend", "report", "--group-by", "day,owner,device,position"])).toBe(
      EXIT.USAGE,
    );
    expect(calls).toHaveLength(0);
  });
});
