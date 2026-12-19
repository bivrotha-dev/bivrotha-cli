import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";

const P = "11111111-1111-1111-1111-111111111111";

function fake(live: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    props: new Map([["app", P]]),
    org: "o1",
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? live : null;
    },
  };
  return { ctx, calls };
}
const item = (extra: Record<string, unknown> = {}) =>
  ({ name: "app", property: "app", ...extra }) as Item;
const a = adapters.propertyWriteProof;

describe("propertyWriteProof config kind (EV-23, EV-109)", () => {
  it("lists a property only once something is set", async () => {
    expect(await a.list(fake({ writeProof: "origin" }).ctx, [item()])).toEqual([]);
    expect(
      await a.list(fake({ writeProof: "visitor_token", pixelWithoutOrigin: true }).ctx, [item()]),
    ).toEqual([{ name: P, propertyId: P, writeProof: "visitor_token", pixelWithoutOrigin: true }]);
  });

  it("view fills the defaults so an omitted field compares equal to the live one", () => {
    expect(a.view?.(item())).toMatchObject({ writeProof: "origin", pixelWithoutOrigin: false });
  });

  it("create and update PATCH the property; remove goes back to the defaults", async () => {
    const { ctx, calls } = fake({});
    await a.create(ctx, item({ writeProof: "monitor" }));
    await a.update(ctx, item({ writeProof: "visitor_token", pixelWithoutOrigin: true }), item());
    await a.remove?.(ctx, { name: P, propertyId: P, writeProof: "monitor" });
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: `properties/${P}`,
        body: { orgId: "o1", writeProof: "monitor", pixelWithoutOrigin: false },
      },
      {
        method: "PATCH",
        path: `properties/${P}`,
        body: { orgId: "o1", writeProof: "visitor_token", pixelWithoutOrigin: true },
      },
      {
        method: "PATCH",
        path: `properties/${P}`,
        body: { orgId: "o1", writeProof: "origin", pixelWithoutOrigin: false },
      },
    ]);
  });
});
