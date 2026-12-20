import { describe, expect, it } from "vitest";
import { fromHistory, isoTime, stableId } from "./history.ts";

describe("history import (DOC-7)", () => {
  it("maps a Mixpanel export row", () => {
    const r = fromHistory("mixpanel", {
      event: "Signed Up",
      properties: { time: 1767225600, distinct_id: "d1", $insert_id: "abc", $os: "x", plan: "p" },
    });
    expect(r).toEqual({
      event: "Signed Up",
      occurredAt: "2026-01-01T00:00:00.000Z",
      subject: "d1",
      eventId: stableId("mixpanel", "abc"),
      properties: { plan: "p" },
    });
  });

  it("maps a PostHog row, keeps its uuid, distinct ids as accounts on request", () => {
    const uuid = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const r = fromHistory(
      "posthog",
      {
        uuid,
        event: "purchase",
        distinct_id: "u9",
        timestamp: "2026-02-01T10:00:00Z",
        properties: { $current_url: "x", total: 5 },
      },
      true,
    );
    expect(r).toEqual({
      event: "purchase",
      occurredAt: "2026-02-01T10:00:00.000Z",
      accountId: "u9",
      eventId: uuid,
      properties: { total: 5 },
    });
  });

  it("maps an Amplitude row with device and user ids", () => {
    const r = fromHistory("amplitude", {
      event_type: "Play Song",
      event_time: "2026-03-01 12:00:00.123",
      device_id: "dev",
      user_id: "u1",
      insert_id: "i1",
      event_properties: { genre: "jazz" },
    });
    expect(r).toMatchObject({
      event: "Play Song",
      occurredAt: "2026-03-01T12:00:00.123Z",
      subject: "dev",
      accountId: "u1",
      eventId: stableId("amplitude", "i1"),
    });
  });

  it("says why a row cannot be imported", () => {
    expect(fromHistory("posthog", { event: "x", timestamp: "2026-01-01T00:00:00Z" })).toBe(
      "no subject",
    );
    expect(fromHistory("amplitude", { event_type: "x", device_id: "d" })).toBe("no event time");
  });

  it("makes stable version-5 ids and reads epoch seconds or milliseconds", () => {
    expect(stableId("a", "b")).toBe(stableId("a", "b"));
    expect(stableId("a", "b")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    expect(isoTime(1767225600000)).toBe(isoTime(1767225600));
  });
});

describe("per-row purposes and the spec-format sources (IN-66)", () => {
  it("copies a row's own purposes, as a list or a comma text", () => {
    const base = { event: "Signed Up", properties: { time: 1767225600, distinct_id: "d1" } };
    expect(
      fromHistory("mixpanel", { ...base, purposes: ["analytics", "advertising"] }),
    ).toMatchObject({ purposes: ["analytics", "advertising"] });
    expect(fromHistory("mixpanel", { ...base, purposes: "analytics, advertising" })).toMatchObject({
      purposes: ["analytics", "advertising"],
    });
    expect(fromHistory("mixpanel", base)).not.toHaveProperty("purposes");
  });

  it("reads --purpose-column from the properties and keeps it out of them", () => {
    const r = fromHistory(
      "posthog",
      {
        event: "x",
        distinct_id: "u1",
        timestamp: "2026-02-01T10:00:00Z",
        properties: { consent: "analytics;personalization", total: 5 },
      },
      false,
      "consent",
    );
    expect(r).toMatchObject({
      purposes: ["analytics", "personalization"],
      properties: { total: 5 },
    });
    expect((r as { properties: object }).properties).not.toHaveProperty("consent");
    const amp = fromHistory(
      "amplitude",
      { event_type: "x", user_id: "u", event_time: "2026-02-01 10:00:00", consent: "advertising" },
      false,
      "consent",
    );
    expect(amp).toMatchObject({ purposes: ["advertising"] });
  });

  it("maps segment and rudderstack track, page and screen rows, skips the rest", () => {
    const track = fromHistory("segment", {
      type: "track",
      event: "Order Completed",
      userId: "u1",
      anonymousId: "a1",
      timestamp: "2026-03-01T10:00:00Z",
      messageId: "m1",
      properties: { total: 9 },
    });
    expect(track).toEqual({
      event: "Order Completed",
      occurredAt: "2026-03-01T10:00:00.000Z",
      subject: "a1",
      accountId: "u1",
      eventId: stableId("segment", "m1"),
      properties: { total: 9 },
    });
    expect(
      fromHistory("rudderstack", {
        type: "page",
        anonymousId: "a1",
        timestamp: "2026-03-01T10:00:00Z",
      }),
    ).toMatchObject({ event: "page_view", subject: "a1" });
    expect(
      fromHistory("rudderstack", {
        type: "screen",
        userId: "u1",
        timestamp: "2026-03-01T10:00:00Z",
      }),
    ).toMatchObject({ event: "screen_view", accountId: "u1" });
    expect(
      fromHistory("segment", { type: "identify", userId: "u1", timestamp: "2026-03-01T10:00:00Z" }),
    ).toContain("only track, page and screen");
    expect(
      fromHistory("segment", { type: "track", event: "x", timestamp: "2026-03-01T10:00:00Z" }),
    ).toBe("no subject");
  });
});
