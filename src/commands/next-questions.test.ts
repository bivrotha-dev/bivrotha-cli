import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { sectionOptions } from "./lookup.ts";
import { nextQuestionsQuery } from "./next-questions.ts";

describe("next-questions (PF-119)", () => {
  it("flags become the query", () => {
    const a = parseArgs([
      "next-questions",
      "u1",
      "--domain",
      "apparel",
      "--limit",
      "3",
      "--set",
      "sizing",
      "--exclude",
      "a.b,c.d",
    ]);
    expect(nextQuestionsQuery(a)).toEqual({
      domain: "apparel",
      limit: "3",
      set: "sizing",
      exclude: "a.b,c.d",
    });
  });
  it("a limit over 20 is refused", () => {
    expect(() =>
      nextQuestionsQuery(parseArgs(["next-questions", "u1", "--limit", "21"])),
    ).toThrow();
  });
});

describe("lookup --min-confidence (PF-121)", () => {
  it("is sent as minConfidence and must be 0..1", () => {
    expect(sectionOptions(parseArgs(["lookup", "u1", "--min-confidence", "0.5"]))).toEqual({
      minConfidence: "0.5",
    });
    expect(() => sectionOptions(parseArgs(["lookup", "u1", "--min-confidence", "2"]))).toThrow();
  });
});
