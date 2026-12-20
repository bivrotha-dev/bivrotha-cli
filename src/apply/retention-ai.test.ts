import { describe, expect, it } from "vitest";
import { adapters } from "./kinds.ts";

const retention = adapters.retention;

describe("retention policies for the AI purposes (MK-91)", () => {
  it("accepts ai_assist and ai_improvement, and their short spellings", () => {
    for (const purpose of ["ai_assist", "ai_improvement", "PURPOSE_AI_ASSIST", "ai", "ai_training"])
      expect(() => retention.check({ days: 30, purpose })).not.toThrow();
  });

  it("keys ai and ai_training as the purposes they stand for", () => {
    expect(retention.key({ name: "r", days: 30, purpose: "ai" })).toBe(
      retention.key({ name: "r", days: 30, purpose: "ai_assist" }),
    );
    expect(retention.key({ name: "r", days: 30, purpose: "ai_training" })).toBe(
      retention.key({ name: "r", days: 30, purpose: "ai_improvement" }),
    );
  });

  it("still refuses a purpose that does not exist", () => {
    expect(() => retention.check({ days: 30, purpose: "llm" })).toThrow(/purpose must be one of/);
  });
});
