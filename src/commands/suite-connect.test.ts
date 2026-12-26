import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";

function setup(handover = 200) {
  const file = join(mkdtempSync(join(tmpdir(), "bv-")), "suite.json");
  writeFileSync(
    file,
    JSON.stringify({
      products: [
        { integration: "chatly", url: "https://p.example", tokenEnv: "P_TOKEN", propertyId: "p1" },
      ],
    }),
  );
  const calls: string[] = [];
  let connected = false;
  const f = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    calls.push(`${method} ${path}`);
    let status = 200;
    let body: unknown = {};
    if (path === "/.well-known/bivrotha") {
      if (method === "GET") body = { sourceKey: "acme", endpointUrl: "https://p.example/in" };
      else status = handover;
    } else if (path === "/api/v1/integrations" && method === "GET")
      body = connected
        ? [{ id: "chatly", sources: [{ sourceKey: "acme", verifiedAt: "2026-12-25" }] }]
        : [];
    else if (path === "/api/v1/integrations") {
      connected = true;
      body = {
        connections: [
          {
            ingestUrl: "https://edge.example/in",
            secret: "whsec_fake",
            outbound: { destinationId: "d1", signingSecret: "whsec_fake2" },
          },
        ],
      };
    } else body = { ok: true };
    return {
      ok: status < 300,
      status,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
    };
  };
  const out: string[] = [];
  const go = () =>
    run(
      ["suite", "connect", "--all", "--file", file, "--token", "t", "--org", "o1"],
      { out: (x) => void out.push(x), err: () => {} },
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", P_TOKEN: "fake" },
        secrets: { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} },
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { calls, out, go };
}

describe("suite connect", () => {
  it("creates, hands over the secrets and verifies both directions", async () => {
    const s = setup();
    expect(await s.go()).toBe(EXIT.OK);
    expect(s.calls).toContain("POST /.well-known/bivrotha");
    expect(s.calls).toContain("POST /api/v1/destinations/d1/test");
    expect(s.out.join("")).not.toContain("whsec_");
  });

  it("keeps the secrets when the product does not take them", async () => {
    const s = setup(500);
    expect(await s.go()).toBe(1);
    expect(s.out.join("")).toContain("whsec_fake");
  });
});
