import { describe, expect, it } from "vitest";
import { emitTypeScript, emitZod } from "./emit.ts";
import { diffSchemas, type Schema, validateSchema } from "./schema.ts";

const field = (extra: Schema): Schema => ({
  type: "object",
  title: "sale_recorded",
  properties: { q: { type: "integer", ...extra } },
});

describe("schema constraints in the CLI (EV-59)", () => {
  it("refuses bounds that cannot hold and a pattern that does not compile", () => {
    const first = (x: Schema) => validateSchema(field(x))[0];
    expect(first({ minimum: 5, maximum: 1 })).toContain("minimum is above maximum");
    expect(first({ minLength: 3, maxLength: 1 })).toContain("minLength is above");
    expect(first({ pattern: "(" })).toContain("does not compile");
    expect(first({ pattern: "a".repeat(257) })).toContain("longer than 256");
    expect(validateSchema(field({ minimum: 1, maximum: 9 }))).toEqual([]);
  });
  it("adding or tightening is major, removing or relaxing is minor", () => {
    const d = (a: Schema, b: Schema) => diffSchemas(field(a), field(b)).level;
    expect(d({}, { minimum: 1 })).toBe("major");
    expect(d({ minimum: 1 }, { minimum: 5 })).toBe("major");
    expect(d({ maximum: 9 }, { maximum: 5 })).toBe("major");
    expect(d({ minimum: 5 }, { minimum: 1 })).toBe("minor");
    expect(d({ maximum: 5 }, {})).toBe("minor");
    expect(d({ pattern: "^a" }, { pattern: "^b" })).toBe("major");
    expect(d({ pattern: "^a" }, {})).toBe("minor");
    expect(d({ minimum: 1 }, { minimum: 1 })).toBe("none");
  });
  it("zod and TypeScript keep the constraints and the quantity value union", () => {
    const s: Schema = {
      type: "object",
      title: "parcel_weighed",
      properties: {
        n: { type: "integer", minimum: 1, maximum: 9 },
        c: { type: "string", pattern: "^[A-Z]{2}$", maxLength: 2 },
        w: {
          type: "object",
          properties: { value: { type: ["number", "string"] } as unknown as Schema },
        },
      },
    };
    const zod = emitZod([s]);
    expect(zod).toContain("z.number().int().min(1).max(9)");
    expect(zod).toContain(".max(2).regex(");
    expect(zod).toContain("z.union([z.number(), z.string()])");
    expect(emitTypeScript([s])).toContain("value?: number | string");
  });
});
