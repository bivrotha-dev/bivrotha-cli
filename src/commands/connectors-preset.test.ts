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

const CATALOG = [
  { id: "stripe", name: "Stripe" },
  {
    id: "acme",
    name: "Acme",
    mapping: { event_name: "$.type", subject: "$.id", "event_map.*": "x" },
  },
];

function setup() {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const f = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    const text = JSON.stringify(method === "GET" ? CATALOG : { ok: true });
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
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, err, go };
}

const DATA = JSON.stringify({ sourceKey: "store-1", propertyId: "p1", secret: "s3cretvalue" });

describe("connectors create --preset (MK-77)", () => {
  it("fills the mapping from the catalog preset and marks the source with it", async () => {
    const t = setup();
    expect(await t.go(["connectors", "create", "--preset", "acme", "--data", DATA])).toBe(EXIT.OK);
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe("/api/v1/integrations");
    expect(t.calls[1]?.body).toEqual({
      orgId: "o1",
      connector: "generic",
      sourceKey: "store-1",
      propertyId: "p1",
      secret: "s3cretvalue",
      mapping: { event_name: "$.type", subject: "$.id", "event_map.*": "x", preset: "acme" },
    });
  });

  it("lets the keys of the body's own mapping win", async () => {
    const t = setup();
    const data = JSON.stringify({ ...JSON.parse(DATA), mapping: { subject: "$.user" } });
    expect(await t.go(["connectors", "create", "--preset", "acme", "--data", data])).toBe(EXIT.OK);
    const sent = t.calls[1]?.body as { mapping: Record<string, string> };
    expect(sent.mapping.subject).toBe("$.user");
  });

  it("refuses an id that is not a webhook preset, and a preset for another connector", async () => {
    const t = setup();
    expect(await t.go(["connectors", "create", "--preset", "stripe", "--data", DATA])).toBe(
      EXIT.NOT_FOUND,
    );
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
    const u = setup();
    const data = JSON.stringify({ ...JSON.parse(DATA), connector: "stripe" });
    expect(await u.go(["connectors", "create", "--preset", "acme", "--data", data])).toBe(
      EXIT.USAGE,
    );
  });

  it("writes subject_metadata_key into the mapping of a billing source", async () => {
    const t = setup();
    const data = JSON.stringify({ ...JSON.parse(DATA), connector: "stripe" });
    const argv = ["connectors", "create", "--subject-metadata-key=uid", "--data", data];
    expect(await t.go(argv)).toBe(EXIT.OK);
    expect(t.calls).toHaveLength(1);
    const sent = t.calls[0]?.body as { mapping: unknown };
    expect(sent.mapping).toEqual({ subject_metadata_key: "uid" });
  });
});
