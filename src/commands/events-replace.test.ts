import { describe, expect, it } from "vitest";
import { replaceBody } from "./events-replace.ts";

describe("events replace (EV-101)", () => {
  const file = { eventName: "purchase", subject: { propertyIdScoped: "u1" }, attributes: { a: 1 } };

  it("takes the property from the flag over the file", () => {
    expect(replaceBody({ ...file, propertyId: "p-file" }, "p-flag")).toMatchObject({
      propertyId: "p-flag",
      eventName: "purchase",
    });
    expect(replaceBody({ ...file, propertyId: "p-file" }, undefined).propertyId).toBe("p-file");
  });

  it("refuses an event with no property, name or subject", () => {
    expect(() => replaceBody(file, undefined)).toThrow(/needs a property/);
    expect(() => replaceBody({ propertyId: "p", subject: {} }, undefined)).toThrow(/eventName/);
    expect(() => replaceBody({ propertyId: "p", eventName: "x" }, undefined)).toThrow(/subject/);
  });
});
