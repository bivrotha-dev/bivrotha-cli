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

function setup() {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      method: init?.method ?? "GET",
      url,
      ...(init?.body ? { body: JSON.parse(init.body) } : {}),
    });
    const text = JSON.stringify({ jobId: "j1" });
    return {
      ok: true,
      status: 202,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  const out: string[] = [];
  const err: string[] = [];
  const go = (argv: string[]) =>
    run(
      [...argv, "--token", "t", "--org", "o1"],
      { out: (x) => void out.push(x), err: (x) => void err.push(x) },
      {
        env: {
          BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
          CI: "1",
        },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, out, err, go };
}

describe("warehouse-exports backfill and reset", () => {
  const ID = "3f2b8c1e-5d4a-4b7e-9c61-0a1b2c3d4e5f";

  it("posts the range", async () => {
    const t = setup();
    const code = await t.go([
      "warehouse-exports",
      "backfill",
      ID,
      "--from",
      "2026-01-01T00:00:00Z",
      "--to",
      "2026-02-01T00:00:00Z",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(t.calls[0]?.method).toBe("POST");
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe(
      `/api/v1/warehouse/exports/${ID}/backfill`,
    );
    expect(t.calls[0]?.body).toEqual({ from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" });
  });

  it("needs --from and --to", async () => {
    const t = setup();
    expect(
      await t.go(["warehouse-exports", "backfill", ID, "--from", "2026-01-01T00:00:00Z"]),
    ).toBe(EXIT.USAGE);
    expect(t.calls).toHaveLength(0);
  });

  it("reset sends --to when given", async () => {
    const t = setup();
    await t.go(["warehouse-exports", "reset", ID, "--to", "2026-03-01T00:00:00Z"]);
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe(`/api/v1/warehouse/exports/${ID}/reset`);
    expect(t.calls[0]?.body).toEqual({ to: "2026-03-01T00:00:00Z" });
  });

  it("leaves the other verbs to the resource", async () => {
    const t = setup();
    await t.go(["warehouse-exports", "list"]);
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe("/api/v1/warehouse/exports");
  });
});
