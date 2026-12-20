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
    text: async () => JSON.stringify({ appOrigins: [], allowNoOrigin: false }),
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

describe("properties origins", () => {
  it("list, add and remove call /properties/{id}/origins", async () => {
    expect(await bv(["properties", "origins", "list", "--property", "p1"])).toBe(EXIT.OK);
    const add = ["properties", "origins", "add", "native", "tauri://localhost", "--property", "p1"];
    expect(await bv(add)).toBe(EXIT.OK);
    expect(await bv(["properties", "origins", "remove", "native", "--property", "p1"])).toBe(
      EXIT.OK,
    );
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain("/api/v1/properties/p1/origins");
    expect(calls[1]?.method).toBe("PUT");
    expect(calls[1]?.body).toEqual({ orgId: "o1", add: ["native", "tauri://localhost"] });
    expect(calls[2]?.body).toEqual({ orgId: "o1", remove: ["native"] });
  });

  it("--confirm-prod sends x-confirm-environment", async () => {
    calls.length = 0;
    const add = ["properties", "origins", "add", "null", "--property", "p1", "--confirm-prod"];
    expect(await bv(add)).toBe(EXIT.OK);
    expect(calls[0]?.headers?.["x-confirm-environment"]).toBe("prod");
  });

  it("needs an origin and a property", async () => {
    expect(await bv(["properties", "origins", "add", "--property", "p1"])).toBe(EXIT.USAGE);
    expect(await bv(["properties", "origins", "list"])).toBe(EXIT.USAGE);
  });
});
