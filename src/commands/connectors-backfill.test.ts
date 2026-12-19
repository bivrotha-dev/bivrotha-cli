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

function setup(token?: string) {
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
          ...(token ? { BIVROTHA_CONNECTOR_API_TOKEN: token } : {}),
        },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, out, err, go };
}

describe("connectors backfill", () => {
  it("posts the window, the types and the key from the environment", async () => {
    const t = setup("rk_test_1");
    const code = await t.go([
      "connectors",
      "backfill",
      "stripe",
      "stripe prod",
      "--since",
      "2026-01-01",
      "--types",
      "invoice.paid, charge.refunded",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.method).toBe("POST");
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe(
      "/api/v1/connectors/stripe/stripe%20prod/backfill",
    );
    expect(t.calls[0]?.body).toEqual({
      since: "2026-01-01",
      types: ["invoice.paid", "charge.refunded"],
      apiToken: "rk_test_1",
    });
  });

  it("needs --since and never puts a key on the command line", async () => {
    const t = setup();
    expect(await t.go(["connectors", "backfill", "stripe", "k"])).toBe(EXIT.USAGE);
    expect(t.calls).toHaveLength(0);
  });

  it("status reads the latest backfill, or the named job", async () => {
    const t = setup();
    await t.go(["connectors", "backfill", "status", "stripe", "k", "--job", "j9"]);
    const u = new URL(t.calls[0]?.url ?? "");
    expect(t.calls[0]?.method).toBe("GET");
    expect(u.pathname).toBe("/api/v1/connectors/stripe/k/backfill");
    expect(u.searchParams.get("jobId")).toBe("j9");
  });

  it("leaves the other connectors verbs to the resource", async () => {
    const t = setup();
    await t.go(["connectors", "list"]);
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe("/api/v1/connectors");
  });
});
