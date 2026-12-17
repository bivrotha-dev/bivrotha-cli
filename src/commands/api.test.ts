import { describe, expect, it } from "vitest";
import { splitPath } from "./api.ts";

describe("splitPath", () => {
  it("separates the query", () => {
    expect(splitPath("/keys?propertyId=p1&x=a%20b")).toEqual({
      path: "/keys",
      query: { propertyId: "p1", x: "a b" },
    });
  });
  it("needs a leading slash", () => {
    expect(() => splitPath("keys")).toThrow(/must start with/);
  });
});
