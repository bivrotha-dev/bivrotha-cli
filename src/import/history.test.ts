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
