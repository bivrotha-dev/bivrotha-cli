import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const P = "00000000-0000-4000-8000-000000000002";

function fake(live: string[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET"
        ? { fixtures: live.map((subject) => ({ subject })), nextCursor: null }
        : null;
    },
  };
  return { ctx, calls };
}
const a = adapters.profileFixtures;
const want = (subject: string): Item =>
  ({ name: subject, subject, propertyId: P, profile: { preset: "buyer" } }) as Item;

describe("profileFixtures (PF-123)", () => {
  it("creates a missing test profile, leaves an existing one and prunes one the file dropped", async () => {
    const { ctx, calls } = fake(["account:old", "account:kept"]);
    const rows = await a.list(ctx, [want("account:kept"), want("account:new")]);
    expect(calls[0]?.path).toBe(`profiles/fixtures?property=${P}&limit=200`);
    const changes = plan(
      { profileFixtures: [want("account:kept"), want("account:new")] },
      { profileFixtures: rows },
      true,
    );
    expect(changes.map((c) => `${c.op} ${c.name}`).sort()).toEqual([
      "create account:new",
      "delete account:old",
    ]);
  });

  it("writes and removes through PUT and DELETE of /profiles/fixtures", async () => {
    const { ctx, calls } = fake([]);
    await a.create(ctx, want("account:new"));
    await a.remove?.(ctx, { name: "account:old", subject: "account:old", propertyId: P });
    expect(calls).toEqual([
      {
        method: "PUT",
        path: `profiles/fixtures?property=${P}`,
        body: { subject: "account:new", profile: { preset: "buyer" } },
      },
      {
        method: "DELETE",
        path: `profiles/fixtures?property=${P}&subject=account%3Aold`,
        body: undefined,
      },
    ]);
  });
});
