import { describe, expect, it } from "vitest";
import { emitProto, emitTypeScript } from "./emit.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  type Schema,
  validateEventSchema,
} from "./schema.ts";

const base: Schema = {
  type: "object",
  title: "purchase",
  "x-version": "1.0.0",
  properties: {
    id: { type: "string" },
    qty: { type: "integer" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["id"],
  additionalProperties: false,
};

describe("compat", () => {
  it("added optional field is minor", () => {
    const n = { ...base, properties: { ...base.properties, note: { type: "string" as const } } };
    expect(diffSchemas(base, n).level).toBe("minor");
  });
  it("removed field, new required, type change are major", () => {
    expect(diffSchemas(base, { ...base, properties: { id: { type: "string" } } }).level).toBe(
      "major",
    );
    expect(diffSchemas(base, { ...base, required: ["id", "qty"] }).level).toBe("major");
    expect(
      diffSchemas(base, { ...base, properties: { ...base.properties, qty: { type: "string" } } })
        .level,
    ).toBe("major");
  });
  it("identical is none; bump check", () => {
    expect(diffSchemas(base, base).level).toBe("none");
    expect(bumpSatisfies("1.0.0", "1.1.0", "minor")).toBe(true);
    expect(bumpSatisfies("1.0.0", "1.1.0", "major")).toBe(false);
    expect(bumpSatisfies("1.4.0", "2.0.0", "major")).toBe(true);
  });
});

describe("validate and emit", () => {
  it("rejects bad schemas", () => {
    expect(validateEventSchema({ ...base, title: "Bad Name" }).length).toBeGreaterThan(0);
    expect(validateEventSchema({ ...base, required: ["nope"] }).length).toBeGreaterThan(0);
    expect(validateEventSchema(base)).toEqual([]);
  });
  it("emits TypeScript and proto", () => {
    const ts = emitTypeScript([base]);
    expect(ts).toContain("export interface PurchaseAttributes");
    expect(ts).toContain("id: string;");
    expect(ts).toContain("qty?: number;");
    expect(ts).toContain("tags?: Array<string>;");
    const p = emitProto([base]);
    expect(p).toContain("message Purchase {");
    expect(p).toContain("repeated string tags = 3;");
  });
});

describe("importPlan", () => {
  it("converts a Segment plan and reports unmapped items", () => {
    const r = importPlan({
      rules: {
        events: [
          {
            name: "Order Completed",
            rules: {
              properties: {
                context: { properties: { ip: {} } },
                properties: {
                  required: ["order_id"],
                  properties: {
                    order_id: { type: "string" },
                    total: { type: ["number", "null"] },
                    meta: { type: "object" },
                  },
                },
              },
            },
          },
          { description: "nameless" },
        ],
      },
    });
    expect(r.schemas).toHaveLength(1);
    expect(r.schemas[0]).toMatchObject({ title: "order_completed", required: ["order_id"] });
    expect(Object.keys(r.schemas[0]?.properties ?? {})).toEqual(["order_id", "total"]);
    expect(validateEventSchema(r.schemas[0])).toEqual([]);
    expect(r.unmapped).toHaveLength(3);
  });
});
