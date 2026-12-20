import { describe, expect, it } from "vitest";
import { applyChanges, planAgainstLive } from "./client.ts";
import { configFromRaw } from "./plan.ts";

// EV-Q7: `bivrotha apply` writes a schema with PUT /schemas, the write path that holds a new custom
// schema to the plan's limit, and stops with the server's plan_limit_reached.
describe("config as code: schemas and the custom-schema limit", () => {
  it("writes through PUT schemas and reports the 402", async () => {
    const puts: string[] = [];
    const http = async (url: string, i?: { method?: string; body?: string }) => {
      const path = (url.split("/api/v1/")[1] ?? "").split("?")[0] ?? "";
      if ((i?.method ?? "GET") === "PUT" && path === "schemas") {
        puts.push(JSON.parse(i?.body ?? "{}").eventName);
        return {
          ok: false,
          status: 402,
          json: async () => ({ error: "plan_limit_reached", limit: 5, used: 5 }),
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };
    const api = { base: "http://x", org: "o1", http: http as never };
    const cfg = configFromRaw({
      schemas: [{ name: "wishlist_shared", jsonSchema: { type: "object" } }],
    });
    const changes = await planAgainstLive(api, cfg, false);
    await expect(applyChanges(api, changes)).rejects.toThrow(
      /PUT schemas: HTTP 402 plan_limit_reached/,
    );
    expect(puts).toEqual(["wishlist_shared"]);
  });
});
