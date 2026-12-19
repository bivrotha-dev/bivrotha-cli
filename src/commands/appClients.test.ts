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
type Call = { method: string; url: string; headers?: Record<string, string>; body?: unknown };
const calls: Call[] = [];
type Init = { method?: string; body?: string; headers?: Record<string, string> };
const f = (async (url: string, init?: Init) => {
  calls.push({
    method: init?.method ?? "GET",
    url,
    headers: init?.headers ?? {},
    ...(init?.body ? { body: JSON.parse(init.body) } : {}),
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ mode: "visitor_token", clients: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" };
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t", "--org", "o1"], io, {
    env,
    secrets: mem(),
    tty: false,
    fetch: f,
  });

describe("properties app-clients", () => {
  it("list and set call /properties/{id}/app-clients; origins still works beside it", async () => {
    expect(await bv(["properties", "app-clients", "list", "--property", "p1"])).toBe(EXIT.OK);
    const set = [
      "properties",
      "app-clients",
      "set",
      "attested",
      "ios:com.example.app:ios_attest:ABCDE12345",
      "android:com.example.app",
      "--property",
      "p1",
    ];
    expect(await bv(set)).toBe(EXIT.OK);
    expect(await bv(["properties", "origins", "list", "--property", "p1"])).toBe(EXIT.OK);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain("/api/v1/properties/p1/app-clients");
    expect(calls[1]?.method).toBe("PUT");
    expect(calls[1]?.body).toEqual({
      orgId: "o1",
      mode: "attested",
      clients: [
        {
          platform: "ios",
          appId: "com.example.app",
          attestation: { provider: "ios_attest", teamId: "ABCDE12345" },
        },
        { platform: "android", appId: "com.example.app" },
      ],
    });
    expect(calls[2]?.url).toContain("/api/v1/properties/p1/origins");
  });

  it("--confirm-prod sends x-confirm-environment", async () => {
    calls.length = 0;
    const set = ["properties", "app-clients", "set", "open", "--property", "p1", "--confirm-prod"];
    expect(await bv(set)).toBe(EXIT.OK);
    expect(calls[0]?.headers?.["x-confirm-environment"]).toBe("prod");
    expect(calls[0]?.body).toEqual({ orgId: "o1", mode: "open", clients: [] });
  });

  it("refuses a bad mode, a bad client and a provider for the wrong platform", async () => {
    for (const argv of [
      ["properties", "app-clients", "set", "closed", "--property", "p1"],
      ["properties", "app-clients", "set", "open", "windows:x", "--property", "p1"],
      [
        "properties",
        "app-clients",
        "set",
        "open",
        "ios:com.example.app:android_integrity",
        "--property",
        "p1",
      ],
      ["properties", "app-clients", "set"],
      ["properties", "app-clients", "list"],
    ])
      expect(await bv(argv)).toBe(EXIT.USAGE);
  });
});
