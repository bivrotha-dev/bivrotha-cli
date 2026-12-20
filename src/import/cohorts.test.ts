import { describe, expect, it } from "vitest";
import { audienceName, importCohorts, membersCsv, readCohorts, readMembers } from "./cohorts.ts";

const amplitude = {
  cohorts: [
    {
      id: "c1",
      name: "Pro users who signed up",
      description: "plan pro and signup in 30 days",
      definition: {
        type: "and",
        children: [
          { type: "property", prop: "plan", op: "is", values: ["pro"] },
          { type: "event", event_type: "signup", op: ">=", value: 1, interval: 30 },
        ],
      },
    },
    {
      id: "c2",
      name: "Funnel droppers",
      definition: { type: "and", children: [{ type: "funnel", steps: ["a", "b"] }] },
    },
    { id: "c3", name: "Uploaded list", type: "static" },
  ],
};

describe("cohort importers (IN-66)", () => {
  it("turns property filters and event counts into a rule audience", () => {
    const r = importCohorts("amplitude", amplitude);
    expect(r.rule).toBe(1);
    expect(r.audiences[0]?.entry).toEqual({
      name: "pro-users-who-signed-up",
      description: "plan pro and signup in 30 days",
      purpose: "analytics",
      definition: {
        version: 2,
        root: {
          op: "and",
          children: [
            { op: "leaf", predicate: { type: "trait", path: "plan", op: "eq", value: "pro" } },
            {
              op: "leaf",
              predicate: { type: "event", name: "signup", op: "gte", count: 1, window_days: 30 },
            },
          ],
        },
      },
    });
  });

  it("makes a static audience of what it cannot read, and says why", () => {
    const r = importCohorts("amplitude", amplitude, "advertising");
    expect(r.list).toBe(2);
    expect(r.audiences[1]).toMatchObject({
      name: "funnel-droppers",
      list: true,
      cohortId: "c2",
      entry: { kind: "static", purpose: "advertising" },
    });
    expect(r.audiences[1]?.entry.definition).toBeUndefined();
    expect(r.unmapped[0]).toContain(
      "Funnel droppers: a funnel rule; imported as a static audience",
    );
    expect(r.unmapped[1]).toContain("Uploaded list: the tool keeps it as a list of people");
  });

  it("reads PostHog groups, behavioural filters and static cohorts", () => {
    const r = importCohorts("posthog", [
      {
        id: 4,
        name: "Active buyers",
        filters: {
          properties: {
            type: "OR",
            values: [
              {
                type: "AND",
                values: [
                  { key: "plan", type: "person", operator: "exact", value: "pro" },
                  {
                    key: "purchase",
                    type: "behavioral",
                    value: "performed_event_multiple",
                    operator: "gte",
                    operator_value: 3,
                    time_value: 2,
                    time_interval: "week",
                  },
                ],
              },
              { key: "email", type: "person", operator: "icontains", value: "@acme.test" },
            ],
          },
        },
      },
      {
        id: 5,
        name: "Churned",
        filters: {
          properties: {
            type: "AND",
            values: [{ key: "x", type: "behavioral", value: "stopped_performing_event" }],
          },
        },
      },
      { id: 6, name: "List", is_static: true },
    ]);
    expect(r.rule).toBe(1);
    expect(JSON.stringify(r.audiences[0]?.entry.definition)).toContain('"window_days":14');
    expect(JSON.stringify(r.audiences[0]?.entry.definition)).toContain('"op":"or"');
    expect(r.list).toBe(2);
    expect(r.unmapped.join("\n")).toContain("stopped performing event on x");
  });

  it("reads Mixpanel and spec-style audiences, including not and set checks", () => {
    const r = importCohorts("mixpanel", [
      {
        id: 1,
        name: "Not churned",
        definition: {
          selector: {
            operator: "and",
            children: [
              { property: "plan", operator: "is set" },
              {
                operator: "not",
                child: { property: "plan", operator: "does not contain", operand: "free" },
              },
              {
                event: { name: "login" },
                operator: ">=",
                operand: 5,
                window: { value: 1, unit: "month" },
              },
            ],
          },
        },
      },
    ]);
    expect(r.rule).toBe(1);
    const s = JSON.stringify(r.audiences[0]?.entry.definition);
    expect(s).toContain('"type":"trait","path":"plan","op":"exists"');
    expect(s).toContain('"window_days":30');
    expect(s).toContain('"op":"not"');
    const seg = importCohorts("segment", [
      {
        name: "Buyers",
        definition: {
          type: "and",
          conditions: [
            {
              type: "event",
              name: "Order Completed",
              operator: ">=",
              value: 1,
              within: { days: 7 },
            },
            { type: "trait", trait: "plan", operator: "=", value: "pro" },
          ],
        },
      },
    ]);
    expect(seg.rule).toBe(1);
    expect(JSON.stringify(seg.audiences[0]?.entry.definition)).toContain(
      '"name":"Order Completed"',
    );
  });

  it("an export with no definition is a list, never a guess", () => {
    const r = importCohorts("mixpanel", { results: [{ id: 9, name: "Mystery" }] });
    expect(r.list).toBe(1);
    expect(r.unmapped[0]).toContain("the export carries no definition");
    expect(readCohorts("mixpanel", { results: [{ id: 9, name: "Mystery" }] })[0]?.reasons).toEqual([
      "the export carries no definition",
    ]);
  });

  it("gives every audience a unique name", () => {
    const taken = new Set<string>();
    expect(audienceName("Power Users!", taken)).toBe("power-users");
    expect(audienceName("power users", taken)).toBe("power-users-2");
    expect(audienceName("***", taken)).toBe("cohort");
  });

  it("reads the member export in each shape and writes the members CSV", () => {
    const by = readMembers([
      { cohort_id: "c2", user_id: "u1" },
      { cohort_id: "c2", distinct_id: "u2" },
      { cohort: "c3", email: "a@b.co" },
    ]);
    expect(by.get("c2")).toEqual(["u1", "u2"]);
    expect(readMembers({ c3: ["x", 7] }).get("c3")).toEqual(["x", "7"]);
    expect(membersCsv(["u1", "u1", "a,b"])).toBe('subject\nu1\n"a,b"\n');
  });
});
