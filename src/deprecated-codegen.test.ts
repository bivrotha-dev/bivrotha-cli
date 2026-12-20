import { describe, expect, it } from "vitest";
import { emitAugment, emitTypeScript } from "./emit.ts";
import { emitDart, emitGo, emitKotlin, emitPython, emitSwift } from "./emit-langs.ts";
import { registryToSchemas } from "./schema.ts";

// EV-60: GET /schemas rows carry the event's deprecation and its deprecated attributes.
const rows = [
  {
    eventName: "old_checkout",
    version: 1,
    jsonSchema: {
      type: "object",
      properties: { order_id: { type: "string" }, coupon: { type: "string" } },
      required: ["order_id"],
    },
    deprecated: {
      since: "2026-12-19T00:00:00Z",
      sunset: "2027-03-01T00:00:00Z",
      replacement: "checkout_started",
    },
    deprecatedFields: { coupon: { since: "2026-12-19T00:00:00Z", replacement: "discount_code" } },
  },
  {
    eventName: "page_seen",
    version: 1,
    jsonSchema: { type: "object", properties: { url: { type: "string" } } },
  },
];
const schemas = registryToSchemas(rows);

describe("deprecated events and fields in generated code (EV-60)", () => {
  it("marks the schemas with the JSON Schema keyword and the sunset and replacement", () => {
    const old = schemas.find((s) => s.title === "old_checkout");
    expect(old).toMatchObject({
      deprecated: true,
      "x-bv-sunset": "2027-03-01T00:00:00Z",
      "x-bv-replacement": "checkout_started",
    });
    expect(old?.properties?.coupon).toMatchObject({
      deprecated: true,
      "x-bv-replacement": "discount_code",
    });
    expect(old?.properties?.order_id?.deprecated).toBeUndefined();
    expect(schemas.find((s) => s.title === "page_seen")?.deprecated).toBeUndefined();
  });

  it("writes @deprecated doc comments in TypeScript", () => {
    const ts = emitTypeScript(schemas);
    expect(ts).toContain(
      "@deprecated Use checkout_started instead. Stops being accepted after 2027-03-01.",
    );
    expect(ts).toContain("@deprecated Use discount_code instead.");
    const augment = emitAugment(schemas);
    expect(augment).toContain("@deprecated Use checkout_started instead.");
    expect(augment).toContain("@deprecated Use discount_code instead.");
    expect(emitTypeScript(schemas.filter((s) => s.title === "page_seen"))).not.toContain(
      "@deprecated",
    );
  });

  it("uses each language's own marker", () => {
    expect(emitSwift(schemas)).toContain("@available(*, deprecated, message:");
    expect(emitKotlin(schemas)).toContain("@Deprecated(");
    expect(emitDart(schemas)).toContain("@Deprecated(");
    expect(emitGo(schemas)).toContain("// Deprecated: Use checkout_started instead.");
    expect(emitPython(schemas)).toContain("# Deprecated: Use discount_code instead.");
  });
});
