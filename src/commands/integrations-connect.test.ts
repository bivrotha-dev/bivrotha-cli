import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const text = JSON.stringify({ connections: [] });
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => text,
    };
  };
  const err: string[] = [];
  const go = (argv: string[]) =>
    run(
      [...argv, "--token", "t", "--org", "o1"],
      { out: () => {}, err: (x) => void err.push(x) },
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, err, go };
}

const file = (name: string, text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-bundle-")), name);
  writeFileSync(p, text);
  return p;
};

describe("integrations connect --file", () => {
  it("posts the bundle's connections with the org", async () => {
    const t = setup();
    const p = file(
      "bundle.yaml",
      [
        "connections:",
        "  - integration: atlas",
        "    propertyId: 5b0b5f0e-3a4c-4c3e-8f1a-0d3b9f1e2a11",
        "    sourceKey: org_1",
        "  - integration: lucida",
        "    propertyId: 6b0b5f0e-3a4c-4c3e-8f1a-0d3b9f1e2a12",
        "    sourceKey: org_1",
        "    outbound:",
        "      endpointUrl: https://lucida.example/ingest",
        "",
      ].join("\n"),
    );
    expect(await t.go(["integrations", "connect", "--file", p])).toBe(EXIT.OK);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.method).toBe("POST");
    expect(new URL(t.calls[0]?.url ?? "").pathname).toBe("/api/v1/integrations");
    expect(t.calls[0]?.body).toEqual({
      orgId: "o1",
      connections: [
        {
          integration: "atlas",
          propertyId: "5b0b5f0e-3a4c-4c3e-8f1a-0d3b9f1e2a11",
          sourceKey: "org_1",
        },
        {
          integration: "lucida",
          propertyId: "6b0b5f0e-3a4c-4c3e-8f1a-0d3b9f1e2a12",
          sourceKey: "org_1",
          outbound: { endpointUrl: "https://lucida.example/ingest" },
        },
      ],
    });
  });

  it("refuses a file with no connections and sends nothing", async () => {
    const t = setup();
    const p = file("empty.json", '{"connections": []}');
    expect(await t.go(["integrations", "connect", "--file", p])).toBe(EXIT.USAGE);
    expect(t.calls).toHaveLength(0);
  });
});
