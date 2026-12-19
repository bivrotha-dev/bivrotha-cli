import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";

const P = "11111111-1111-1111-1111-111111111111";

function fake(live: string[], confirmEnv?: string) {
  const calls: { method: string; path: string; body?: unknown; headers?: unknown }[] = [];
  const ctx: Ctx = {
    props: new Map([["web", P]]),
    org: "o1",
    confirmEnv,
    call: async (method, path, body, headers) => {
      calls.push({ method, path, body, headers });
      return method === "GET" ? { origins: live.map((origin) => ({ origin })) } : null;
    },
  };
  return { ctx, calls };
}
const item = (origins: string[]) => ({ name: "web", property: "web", origins }) as Item;
const a = adapters.propertyOrigins;

describe("propertyOrigins config kind (F-P31)", () => {
  it("lists the live origins sorted and skips a property that has none", async () => {
    const { ctx } = fake(["tauri://localhost", "native"]);
    expect(await a.list(ctx, [item([])])).toEqual([
      { name: P, propertyId: P, origins: ["native", "tauri://localhost"] },
    ]);
    expect(await a.list(fake([]).ctx, [item([])])).toEqual([]);
  });

  it("update sends only the difference; nothing changes, nothing is sent", async () => {
    const { ctx, calls } = fake([]);
    await a.update(ctx, item(["native", "app://x"]), { name: P, origins: ["app://old", "native"] });
    expect(calls).toEqual([
      {
        method: "PUT",
        path: `properties/${P}/origins`,
        body: { orgId: "o1", add: ["app://x"], remove: ["app://old"] },
        headers: undefined,
      },
    ]);
    calls.length = 0;
    await a.update(ctx, item(["native"]), { name: P, origins: ["native"] });
    expect(calls).toEqual([]);
  });

  it("create adds all, remove drops all, and prod confirmation travels as a header", async () => {
    const { ctx, calls } = fake([], "prod");
    await a.create(ctx, item(["native"]));
    await a.remove?.(ctx, { name: P, propertyId: P, origins: ["native"] });
    expect(calls.map((c) => c.body)).toEqual([
      { orgId: "o1", add: ["native"] },
      { orgId: "o1", remove: ["native"] },
    ]);
    expect(calls[0]?.headers).toEqual({ "x-confirm-environment": "prod" });
  });
});
