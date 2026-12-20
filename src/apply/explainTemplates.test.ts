import { describe, expect, it } from "vitest";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

/** A fake edge of the management API: `es` has two overrides, every other locale none. */
function fake() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "o1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method !== "GET") return null;
      const locale = new URL(`http://x/${path}`).searchParams.get("locale");
      return {
        templates:
          locale === "es"
            ? [
                { code: "interest_events", override: { one: "Uno", other: "Varios" } },
                { code: "pref_stated", override: { other: "Lo dijiste." } },
                { code: "computed", override: null },
              ]
            : [{ code: "computed", override: null }],
      };
    },
  };
  return { ctx, calls };
}
const a = adapters.explainTemplates;

describe("explainTemplates (MK-98)", () => {
  it("lists one item per locale with its own texts, a plain string when there is no singular", async () => {
    const { ctx } = fake();
    expect(await a.list(ctx, [])).toEqual([
      {
        name: "es",
        templates: { interest_events: { one: "Uno", other: "Varios" }, pref_stated: "Lo dijiste." },
      },
    ]);
  });

  it("a file that names the same texts is in sync", async () => {
    const { ctx } = fake();
    const rows = await a.list(ctx, []);
    const d = {
      name: "es",
      templates: {
        pref_stated: { other: "Lo dijiste." },
        interest_events: { one: "Uno", other: "Varios" },
      },
    } as Item;
    expect(plan({ explainTemplates: [a.view?.(d) ?? d] }, { explainTemplates: rows })).toEqual([]);
  });

  it("an update sends null for a code the file no longer names", async () => {
    const { ctx, calls } = fake();
    const [live] = await a.list(ctx, []);
    calls.length = 0;
    await a.update(ctx, { name: "es", templates: { pref_stated: "Otro." } } as Item, live as Item);
    expect(calls).toEqual([
      {
        method: "PUT",
        path: "explain-templates",
        body: {
          orgId: "o1",
          locale: "es",
          templates: { pref_stated: "Otro.", interest_events: null },
        },
      },
    ]);
  });

  it("removing a locale deletes its texts", async () => {
    const { ctx, calls } = fake();
    await a.remove?.(ctx, { name: "es", templates: {} } as Item);
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "explain-templates?locale=es" });
  });

  it("refuses a name that is not a locale, a bad text and an over-long text", () => {
    expect(() => a.check?.({ name: "xx", templates: {} })).toThrow(/locale/);
    expect(() => a.check?.({ name: "es", templates: { computed: 3 } })).toThrow(/a text/);
    expect(() => a.check?.({ name: "es", templates: { computed: "x".repeat(301) } })).toThrow(
      /300/,
    );
    expect(() => a.check?.({ name: "es", templates: { computed: "ok" } })).not.toThrow();
  });
});
