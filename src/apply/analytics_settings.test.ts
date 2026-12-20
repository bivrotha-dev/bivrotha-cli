import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const live = {
  groupMinCohort: 10,
  isDefault: true,
  tz: "Europe/Berlin",
  weekStart: "monday",
  tzIsDefault: false,
};

function fake() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "GET" ? live : null;
    },
  };
  return { ctx, calls };
}
const a = adapters.analyticsSettings;

describe("analyticsSettings (AJ-89, MK-10)", () => {
  it("reads the three settings; a file that names the stored ones, or fewer, is in sync", async () => {
    const { ctx } = fake();
    const rows = await a.list(ctx, []);
    expect(rows).toEqual([
      { name: "default", groupMinCohort: 10, tz: "Europe/Berlin", weekStart: "monday" },
    ]);
    const same = { name: "default", tz: "Europe/Berlin" } as Item;
    expect(plan({ analyticsSettings: [same] }, { analyticsSettings: rows })).toEqual([]);
    const other = { name: "default", weekStart: "sunday" } as Item;
    expect(
      plan({ analyticsSettings: [other] }, { analyticsSettings: rows }).map((c) => c.op),
    ).toEqual(["update"]);
  });

  it("PUT sends only what the file names", async () => {
    const { ctx, calls } = fake();
    await a.update(ctx, { name: "default", weekStart: "sunday" } as Item, {} as Item);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.path).toContain("analytics/settings");
    expect(put?.body).toEqual({ orgId: "o1", weekStart: "sunday" });
  });
});
