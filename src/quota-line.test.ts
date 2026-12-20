import { describe, expect, it } from "vitest";
import { errorText } from "./http.ts";
import { quotaLine } from "./quota-line.ts";

describe("quotaLine (OP-45)", () => {
  it("names meter, used of limit and resetsAt", () => {
    expect(
      quotaLine({
        error: "quota_exceeded",
        meter: "accepted_events",
        used: 100000,
        limit: 100000,
        resetsAt: "2027-01-01T00:00:00Z",
        upgradeUrl: "https://app.example/billing",
      }),
    ).toBe(
      "quota used up for accepted_events (100000 of 100000); resets 2027-01-01T00:00:00Z; upgrade at https://app.example/billing",
    );
  });
  it("reads a nested error object and ignores other errors", () => {
    expect(
      quotaLine({
        error: { code: "quota_exceeded", meter: "activation_calls", limit: 5, used: 4 },
      }),
    ).toBe("quota used up for activation_calls (4 of 5)");
    expect(quotaLine({ error: "rate_limited" })).toBeUndefined();
    expect(quotaLine("x")).toBeUndefined();
  });
});

describe("errorText on a quota stop (OP-45)", () => {
  it("leads with the quota line", () => {
    const body = JSON.stringify({
      error: "quota_exceeded",
      meter: "accepted_events",
      used: 5,
      limit: 5,
    });
    expect(errorText(429, body)).toContain(
      "HTTP 429 quota_exceeded: quota used up for accepted_events (5 of 5)",
    );
  });
});
