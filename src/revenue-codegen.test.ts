import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit.ts";
import { registryToSchemas } from "./schema.ts";

// EV-51: a money field that feeds a revenue stream says so in the generated type.
const schemas = registryToSchemas([
  {
    eventName: "sale_recorded",
    version: 1,
    jsonSchema: {
      type: "object",
      properties: {
        order_id: { type: "string" },
        total: {
          type: "object",
          properties: { amount: { type: "string" }, currency: { type: "string" } },
          "x-bv-revenue": { stream: "gmv" },
        },
      },
    },
  },
]);

describe("revenue streams in the generated types", () => {
  it("writes the stream as a doc comment on the tagged field only", () => {
    const src = emitTypeScript(schemas);
    expect(src).toContain("Counts as revenue in the stream gmv.");
    expect(src.match(/Counts as revenue/g)).toHaveLength(1);
  });
});
