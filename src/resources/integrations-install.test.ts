import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const run = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = {
    ctx: { org: "o1", property: "p1" },
    mgmt: async (...a: unknown[]) => {
      calls.push(a);
      return { authorizeUrl: "https://acme.myshopify.com/admin/oauth/authorize?state=s" };
    },
  };
  const r = RESOURCES.find((x) => x.name === "integrations");
  if (!r) throw new Error("no integrations resource");
  const out = await runResource(c as unknown as Client, r, parseArgs(argv));
  return { calls, out };
};

describe("integrations install", () => {
  it("GETs /integrations/<id>/install with the property and the account", async () => {
    const { calls, out } = await run([
      "integrations",
      "install",
      "shopify",
      "--account",
      "acme.myshopify.com",
    ]);
    expect(calls[0]).toEqual([
      "GET",
      "integrations/shopify/install",
      { query: { propertyId: "p1", account: "acme.myshopify.com" } },
    ]);
    expect(out).toMatchObject({ authorizeUrl: expect.stringContaining("oauth/authorize") });
  });
  it("needs the integration id", async () => {
    await expect(run(["integrations", "install"])).rejects.toThrow(/integrations install/);
  });
});
