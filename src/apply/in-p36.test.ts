import { describe, expect, it } from "vitest";
import { importCohorts } from "../import/cohorts.ts";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

/** IN-66: a static audience from `import <tool> cohorts` goes through `apply` like any other audience. */

const cohorts = {
  cohorts: [{ id: "c1", name: "Funnel droppers", is_static: true }],
};

describe("apply takes the static audiences of the cohort importer", () => {
  const entry = importCohorts("posthog", cohorts, "analytics").audiences[0]?.entry as Item;

  it("emits kind static and no definition", () => {
    expect(entry.kind).toBe("static");
    expect(entry.definition).toBeUndefined();
  });

  it("creates it with kind static and no definition", async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const ctx: Ctx = {
      props: new Map(),
      call: async (method, path, body) => {
        calls.push({ method, path, body });
        return null;
      },
    };
    const changes = plan({ audiences: [entry] }, { audiences: [] });
    expect(changes.map((c) => c.op)).toEqual(["create"]);
    await adapters.audiences.create(ctx, entry);
    const sent = calls[0]?.body as Record<string, unknown>;
    expect(calls[0]).toMatchObject({ method: "POST", path: "audiences" });
    expect(sent.kind).toBe("static");
    expect("definition" in sent).toBe(false);
  });

  it("plans no change against the live static row", () => {
    const live = { ...entry, id: "a1", definition: null, createdAt: "2026-12-19" } as Item;
    expect(plan({ audiences: [entry] }, { audiences: [live] })).toEqual([]);
  });
});
