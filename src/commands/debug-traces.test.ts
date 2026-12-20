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
    text: async () => JSON.stringify({ traces: [], nextCursor: null }),
  };
}) as unknown as typeof fetch;
const out: string[] = [];
const io = { out: (s: string) => void out.push(s), err: () => undefined };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("debug traces (OP-34)", () => {
  it("sends every filter under the API's name, newest first with -at", async () => {
    calls.length = 0;
    const code = await bv([
      "debug",
      "traces",
      "--event",
      "order_paid",
      "--outcome",
      "dropped",
      "--stage",
      "consent",
      "--request",
      "req-12345678",
      "--from",
      "2026-12-19",
      "--sort",
      "-at",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    const u = new URL(calls[0]?.url ?? "");
    expect(u.pathname).toBe("/api/v1/debug/traces");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      orgId: "o1",
      eventName: "order_paid",
      outcome: "dropped",
      stage: "consent",
      requestId: "req-12345678",
      from: "2026-12-19",
      sort: "-at",
      limit: "100",
    });
  });
});
