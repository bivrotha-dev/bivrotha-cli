import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { entryOf } from "./preferences-entries.ts";

describe("preferences add (PF-73, PF-75)", () => {
  it("a bare value stays a string and value:weight becomes an entry", () => {
    const a = parseArgs(["preferences", "add", "s", "followed_sellers", "s1"]);
    expect(entryOf("s1", a)).toBe("s1");
    expect(entryOf("s1:0.5", a)).toEqual({ value: "s1", weight: 0.5 });
  });
  it("--expires-at and --note go on every value; a weight over 1 is refused", () => {
    const a = parseArgs([
      "preferences",
      "add",
      "s",
      "k",
      "v",
      "--expires-at",
      "2031-01-31T00:00:00Z",
      "--note",
      "x",
    ]);
    expect(entryOf("v", a)).toEqual({ value: "v", expiresAt: "2031-01-31T00:00:00Z", note: "x" });
    expect(() => entryOf("v:2", a)).toThrow();
  });
});
