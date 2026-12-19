import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";
import { type Ctx, resolveCtx } from "./ctx.ts";
import { client } from "./http.ts";
import { isDryRun, renderDryRun } from "./output.ts";

const result = {
  dryRun: true as const,
  status: 200,
  resource: { key: "f" },
  diff: [{ path: "rolloutPct", before: 10, after: 50 }],
  requires: {
    permission: "property.manage",
    feature: null,
    requiredPlan: null,
    planOk: true,
    approval: { kind: "flags", name: "f", satisfied: false },
    confirmEnvironment: "prod",
  },
  events: ["flag.save"],
};

describe("--dry-run (DX-86)", () => {
  it("is a global switch that adds ?dryRun=1 to writes only", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => {
      urls.push(u);
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const a = parseArgs(["flags", "update", "f", "--dry-run"]);
    const ctx: Ctx = resolveCtx(a, { BIVROTHA_TOKEN: "t", BIVROTHA_ORG: "o1" }, { profiles: {} });
    expect(ctx.dryRun).toBe(true);
    const c = client(ctx, f);
    await c.mgmt("PATCH", "flags/f", { body: {} });
    await c.mgmt("GET", "flags/f");
    expect(urls[0]).toContain("dryRun=1");
    expect(urls[1]).not.toContain("dryRun");
  });

  it("does not add it without the switch", () => {
    const ctx = resolveCtx(parseArgs(["flags"]), { BIVROTHA_TOKEN: "t" }, { profiles: {} });
    expect(ctx.dryRun).toBe(false);
  });

  it("prints the diff, what it requires and the events", () => {
    expect(isDryRun(result)).toBe(true);
    expect(isDryRun({ dryRun: true, policy: {} })).toBe(false);
    const text = renderDryRun(result);
    expect(text).toContain("nothing was changed");
    expect(text).toContain("rolloutPct: 10 -> 50");
    expect(text).toContain('approval of flags "f": NOT met');
    expect(text).toContain("x-confirm-environment: prod");
    expect(text).toContain("audit events: flag.save");
  });
});
