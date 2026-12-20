import { describe, expect, it } from "vitest";
import { stableId } from "./history.ts";
import { fromMerge, fromPerson, planPeople, readRows } from "./people.ts";

const NOW = new Date("2026-12-19T12:00:00Z");

describe("people export rows (IN-66)", () => {
  it("reads NDJSON, a JSON array, a wrapped list and CSV", () => {
    expect(readRows('{"a":1}\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(readRows('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(readRows('{"results":[{"a":1},{"a":2}],"page":0}')).toHaveLength(2);
    expect(readRows("User_ID,plan\nu1,pro\n")).toEqual([{ user_id: "u1", plan: "pro" }]);
    expect(() => readRows('{"a":1}\nnope')).toThrow("line 2");
  });

  it("maps a Mixpanel profile: reserved names become plain traits, internals are dropped", () => {
    const p = fromPerson("mixpanel", {
      $distinct_id: "d1",
      $properties: {
        $email: "a@b.co",
        $name: "Ann",
        $country_code: "DE",
        $last_seen: "2026-12-01T10:00:00",
        $created: "2026-01-02T00:00:00",
        mp_lib: "web",
        plan: "pro",
      },
    });
    expect(p).toEqual({
      externalId: "d1",
      aliases: [],
      traits: {
        email: "a@b.co",
        name: "Ann",
        country: "DE",
        created_at: "2026-01-02T00:00:00",
        plan: "pro",
      },
      seenAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("maps an Amplitude user: user properties and the location fields", () => {
    expect(
      fromPerson("amplitude", {
        user_id: "u9",
        user_properties: { plan: "pro", "[Amplitude] Region": "x" },
        country: "FR",
        last_seen: 1767225600,
      }),
    ).toEqual({
      externalId: "u9",
      aliases: [],
      traits: { plan: "pro", country: "FR" },
      seenAt: "2026-01-01T00:00:00.000Z",
    });
    expect(fromPerson("amplitude", { amplitude_id: 77, user_properties: { a: 1 } })).toMatchObject({
      externalId: "77",
    });
  });

  it("maps a PostHog person: every distinct id is an alias of the first", () => {
    const p = fromPerson("posthog", {
      distinct_ids: ["u1", "anon-9"],
      properties: { $email: "a@b.co", $browser: "x", plan: "pro" },
      created_at: "2026-02-01T00:00:00Z",
    });
    expect(p).toMatchObject({
      externalId: "u1",
      aliases: ["anon-9"],
      traits: { email: "a@b.co", plan: "pro" },
    });
  });

  it("maps an identify-shaped row of the common spec, and the purposes column", () => {
    const p = fromPerson(
      "segment",
      {
        userId: "u1",
        traits: { plan: "pro", consent_purposes: "analytics;personalization" },
        timestamp: "2026-12-10T00:00:00Z",
      },
      "consent_purposes",
    );
    expect(p).toEqual({
      externalId: "u1",
      aliases: [],
      traits: { plan: "pro" },
      seenAt: "2026-12-10T00:00:00.000Z",
      purposes: ["analytics", "personalization"],
    });
    expect(
      fromPerson("rudderstack", { anonymousId: "a1", traits: { x: 1 }, purposes: ["analytics"] }),
    ).toMatchObject({
      externalId: "a1",
      purposes: ["analytics"],
    });
  });

  it("says why a row is skipped", () => {
    expect(fromPerson("mixpanel", { $properties: { a: 1 } })).toBe("no id for the person");
    expect(fromPerson("segment", { userId: "u1", traits: {} })).toBe("no traits");
  });
});

describe("planPeople", () => {
  const rows = [
    {
      $distinct_id: "d1",
      $properties: { $email: "a@b.co", plan: "pro", $last_seen: "2026-12-18T00:00:00Z" },
    },
    {
      $distinct_id: "d2",
      $properties: { plan: "free", $last_seen: "2020-01-01T00:00:00Z", purposes: "advertising" },
    },
    { $distinct_id: "d1", $properties: { plan: "again" } },
    { $properties: { plan: "x" } },
  ];
  const plan = planPeople("mixpanel", rows, {
    accountIds: false,
    purposes: ["analytics"],
    namespace: "mixpanel",
    now: NOW,
  });

  it("makes one identify event per person with the row's purposes first, the flag's otherwise", () => {
    expect(plan.events).toHaveLength(2);
    expect(plan.events[0]).toMatchObject({
      eventName: "identify",
      occurredAt: "2026-12-18T00:00:00.000Z",
      subject: { propertyIdScoped: "d1" },
      purposes: ["analytics"],
      attributes: { email: "a@b.co", plan: "pro" },
    });
    expect(plan.events[0]?.eventId).toBe(
      stableId("people:mixpanel", "d1\u00002026-12-18T00:00:00.000Z"),
    );
    expect(plan.events[1]).toMatchObject({ purposes: ["advertising"] });
  });

  it("stamps an old last-seen time at the edge of the backfill window and counts it", () => {
    expect(plan.clamped).toBe(1);
    expect(plan.events[1]?.occurredAt).toBe(
      new Date(NOW.getTime() - 394 * 86_400_000).toISOString(),
    );
  });

  it("maps every id to its subject in the tool's namespace and lists what it skipped", () => {
    expect(plan.mappings).toEqual([
      { namespace: "mixpanel", externalId: "d1", subject: "d1", verified: true },
      { namespace: "mixpanel", externalId: "d2", subject: "d2", verified: true },
    ]);
    expect(plan.skipped).toEqual([
      { row: 3, why: "d1 is already in the file" },
      { row: 4, why: "no id for the person" },
    ]);
  });

  it("with account ids the subject is account:<id> and the event carries the account", () => {
    const p = planPeople("segment", [{ userId: "u1", traits: { a: 1 } }], {
      accountIds: true,
      purposes: ["analytics"],
      namespace: "legacy",
      now: NOW,
    });
    expect(p.events[0]).toMatchObject({ subject: { propertyIdScoped: "u1", accountId: "u1" } });
    expect(p.mappings).toEqual([
      { namespace: "legacy", externalId: "u1", subject: "account:u1", verified: true },
    ]);
  });

  it("skips a row with no purposes at all, and never grants a default", () => {
    const p = planPeople("segment", [{ userId: "u1", traits: { a: 1 } }], {
      accountIds: false,
      purposes: [],
      namespace: "segment",
      now: NOW,
    });
    expect(p.events).toEqual([]);
    expect(p.skipped[0]?.why).toContain("no purposes");
  });
});

describe("merge rows", () => {
  it("reads each tool's shape", () => {
    expect(fromMerge("segment", { type: "alias", previousId: "a1", userId: "u1" })).toEqual({
      anonymousId: "a1",
      accountId: "u1",
    });
    expect(
      fromMerge("mixpanel", {
        event: "$merge",
        properties: { $distinct_ids: ["u1", "$device:abc"] },
      }),
    ).toEqual({ anonymousId: "$device:abc", accountId: "u1" });
    expect(fromMerge("amplitude", { device_id: "d1", user_id: "u1" })).toEqual({
      anonymousId: "d1",
      accountId: "u1",
    });
    expect(
      fromMerge("posthog", { distinct_ids: ["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "u1"] }),
    ).toEqual({
      anonymousId: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
      accountId: "u1",
    });
  });
  it("says why a row is not a pair", () => {
    expect(fromMerge("segment", { userId: "u1" })).toContain("anonymous id and a user id");
    expect(fromMerge("amplitude", { device_id: "x", user_id: "x" })).toBe("both ids are the same");
  });
});
