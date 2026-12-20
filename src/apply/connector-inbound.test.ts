import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";

function fake(live: unknown) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    props: new Map(),
    org: "o1",
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? live : null;
    },
  };
  return { ctx, calls };
}
const a = adapters.connectorInbound;
const src = { name: "x", connector: "envelope", sourceKey: "ws_1" } as Item;

describe("connectorInbound config kind (IN-42)", () => {
  it("lists only sources with rules or unmapped keep", async () => {
    const rows = [
      {
        connector: "envelope",
        sourceKey: "ws_1",
        inbound: { "order.created": { event: "purchase" } },
      },
      { connector: "envelope", sourceKey: "ws_2", inbound: {}, unmapped: "drop" },
      { connector: "envelope", sourceKey: "ws_3", inbound: {}, unmapped: "keep" },
      {
        connector: "envelope",
        sourceKey: "ws_4",
        inbound: { "a.b": { event: "x" } },
        disabled: true,
      },
    ];
    const got = await a.list(fake(rows).ctx);
    expect(got.map((r) => r.name)).toEqual(["envelope/ws_1", "envelope/ws_3"]);
  });

  it("update removes a rule the file no longer lists", async () => {
    const { ctx, calls } = fake([]);
    await a.update(
      ctx,
      { ...src, inbound: { "order.created": { event: "purchase" } }, unmapped: "keep" },
      {
        ...src,
        inbound: { "order.created": { event: "order" }, "order.refunded": { event: "refund" } },
      },
    );
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: "connectors/envelope/ws_1",
        body: {
          orgId: "o1",
          inbound: { "order.created": { event: "purchase" }, "order.refunded": null },
          unmapped: "keep",
        },
      },
    ]);
  });

  it("sends reads only when the file names it (IN-77)", async () => {
    const { ctx, calls } = fake([]);
    await a.update(ctx, { ...src, inbound: {}, reads: ["panel"] }, { ...src, inbound: {} });
    await a.update(ctx, { ...src, inbound: {} }, { ...src, inbound: {} });
    expect((calls[0]?.body as { reads?: unknown })?.reads).toEqual(["panel"]);
    expect(calls[1]?.body).not.toHaveProperty("reads");
  });

  it("remove clears every rule and goes back to drop", async () => {
    const { ctx, calls } = fake([]);
    await a.remove?.(ctx, { ...src, inbound: { "a.b": { event: "x" } }, unmapped: "keep" });
    expect(calls[0]?.body).toEqual({ orgId: "o1", inbound: { "a.b": null }, unmapped: "drop" });
  });

  it("view fills the defaults so an omitted field compares equal to the live one", () => {
    expect(a.view?.(src)).toMatchObject({ inbound: {}, unmapped: "drop" });
  });
});
