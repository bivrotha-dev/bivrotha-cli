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
    text: async () => JSON.stringify({ conflicts: [], frozen: [], nextCursor: null }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", BIVROTHA_API_KEY: "bvk_x" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("identity conflicts, frozen, review (EV-80, EV-83)", () => {
  it("lists conflicts and frozen profiles with their filters", async () => {
    calls.length = 0;
    await bv([
      "identity",
      "conflicts",
      "--since",
      "2026-12-01",
      "--reason",
      "limit_reached",
      "--limit",
      "5",
    ]);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.pathname).toMatch(/\/identity\/conflicts$/);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      since: "2026-12-01",
      reason: "limit_reached",
      limit: "5",
    });
    calls.length = 0;
    await bv(["identity", "frozen", "--reviewed", "false"]);
    const v = new URL(calls[0]?.url ?? "");
    expect(v.pathname).toMatch(/\/identity\/frozen$/);
    expect(v.searchParams.get("reviewed")).toBe("false");
  });

  it("review posts the decision", async () => {
    calls.length = 0;
    await bv([
      "identity",
      "review",
      "acct_1",
      "--action",
      "unfreeze",
      "--cap",
      "200",
      "--note",
      "household",
    ]);
    expect(calls[0]?.method).toBe("POST");
    expect(new URL(calls[0]?.url ?? "").pathname).toMatch(/\/identity\/review$/);
    expect(calls[0]?.body).toEqual({
      subject: "acct_1",
      action: "unfreeze",
      cap: 200,
      note: "household",
    });
    calls.length = 0;
    await bv(["identity", "review", "acct_1", "--action", "split", "--merge", "7"]);
    expect(calls[0]?.body).toEqual({ subject: "acct_1", action: "split", mergeId: 7 });
  });

  it("refuses a review that is missing or contradicts itself", async () => {
    calls.length = 0;
    for (const argv of [
      ["identity", "review", "acct_1"],
      ["identity", "review", "--action", "keep"],
      ["identity", "review", "acct_1", "--action", "keep", "--cap", "10"],
      ["identity", "review", "acct_1", "--action", "unfreeze", "--cap", "1"],
      ["identity", "review", "acct_1", "--action", "unfreeze", "--merge", "1"],
    ]) {
      const r = await bv(argv);
      expect(r).toBe(EXIT.USAGE);
    }
    expect(calls).toHaveLength(0);
  });
});
