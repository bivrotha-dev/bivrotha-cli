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
    text: async () => JSON.stringify({ merges: [], nextCursor: null }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });

describe("identity merges and unmerge (EV-84)", () => {
  it("lists merges with the filters as the query", async () => {
    calls.length = 0;
    const code = await bv([
      "identity",
      "merges",
      "--from",
      "2026-12-01",
      "--to",
      "2026-12-02",
      "--method",
      "account_id",
      "--source",
      "alias",
      "--property",
      "0b9f3c1e-5d2a-4a57-9a43-1c6f0e8d7b21",
      "--reverted",
    ]);
    expect(code).toBe(0);
    const u = new URL(calls[0]?.url ?? "");
    expect(calls[0]?.method).toBe("GET");
    expect(u.pathname).toMatch(/\/identity\/merges$/);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-02",
      method: "account_id",
      source: "alias",
      propertyId: "0b9f3c1e-5d2a-4a57-9a43-1c6f0e8d7b21",
      reverted: "true",
    });
  });

  it("unmerge is a dry run unless --apply", async () => {
    calls.length = 0;
    await bv(["identity", "unmerge", "--from", "2026-12-01", "--to", "2026-12-02"]);
    expect(calls[0]?.method).toBe("POST");
    expect(new URL(calls[0]?.url ?? "").pathname).toMatch(/\/identity\/unmerge$/);
    expect(calls[0]?.body).toEqual({
      filter: { from: "2026-12-01", to: "2026-12-02" },
      dryRun: true,
    });
    calls.length = 0;
    await bv([
      "identity",
      "unmerge",
      "--from",
      "2026-12-01",
      "--to",
      "2026-12-02",
      "--method",
      "account_id",
      "--limit",
      "50",
      "--apply",
    ]);
    expect(calls[0]?.body).toEqual({
      filter: { from: "2026-12-01", to: "2026-12-02", method: "account_id" },
      dryRun: false,
      limit: 50,
    });
  });

  it("refuses unmerge without a window or with a bad limit, and sends nothing", async () => {
    calls.length = 0;
    expect(await bv(["identity", "unmerge", "--from", "2026-12-01"])).toBe(EXIT.USAGE);
    expect(await bv(["identity", "unmerge", "--from", "a", "--to", "b", "--limit", "5001"])).toBe(
      EXIT.USAGE,
    );
    expect(calls).toHaveLength(0);
  });
});
