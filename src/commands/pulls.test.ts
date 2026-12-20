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

function setup(secret?: string) {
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
      status: 200,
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
          ...(secret ? { BIVROTHA_PULL_SECRET: secret } : {}),
        },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, out, err, go };
}

describe("pulls", () => {
  it("creates a vendor pull with the key from the environment, never from a flag", async () => {
    const t = setup("rk_live_1");
    const code = await t.go([
      "pulls",
      "create",
      "--property",
      "p1",
      "--name",
      "history",
      "--every",
      "60",
      "--connector",
      "acme",
      "--since",
      "2026-12-01",
    ]);
    expect(code).toBe(0);
    expect(t.calls[0]?.method).toBe("POST");
    expect(t.calls[0]?.url).toContain("/api/v1/sources/pulls");
    expect(t.calls[0]?.body).toEqual({
      propertyId: "p1",
      kind: "vendor_api",
      connector: "acme",
      name: "history",
      scheduleMinutes: 60,
      since: "2026-12-01T00:00:00.000Z",
      secret: "rk_live_1",
    });
  });

  it("creates a bucket pull from --config and refuses a missing key or a short schedule", async () => {
    const t = setup("{}");
    const cfg = JSON.stringify({ provider: "s3", bucket: "bkt", format: "ndjson", mode: "events" });
    await t.go([
      "pulls",
      "create",
      "--property",
      "p1",
      "--name",
      "b",
      "--every",
      "15",
      "--config",
      cfg,
    ]);
    expect(t.calls[0]?.body).toMatchObject({ kind: "bucket", config: JSON.parse(cfg) });
    const nokey = setup();
    expect(
      await nokey.go([
        "pulls",
        "create",
        "--property",
        "p1",
        "--name",
        "b",
        "--every",
        "15",
        "--config",
        cfg,
      ]),
    ).toBe(EXIT.USAGE);
    expect(
      await t.go([
        "pulls",
        "create",
        "--property",
        "p1",
        "--name",
        "b",
        "--every",
        "5",
        "--config",
        cfg,
      ]),
    ).toBe(EXIT.USAGE);
  });

  it("lists, runs and reads the runs", async () => {
    const t = setup();
    await t.go(["pulls", "list"]);
    await t.go(["pulls", "run", "x1"]);
    await t.go(["pulls", "runs", "x1", "--limit", "5"]);
    expect(
      t.calls.map((c) => `${c.method} ${c.url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]}`),
    ).toEqual([
      "GET /api/v1/sources/pulls",
      "POST /api/v1/sources/pulls/x1/run",
      "GET /api/v1/sources/pulls/x1/runs",
    ]);
    expect(t.calls[2]?.url).toContain("limit=5");
  });
});
