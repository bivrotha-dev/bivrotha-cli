import { describe, expect, it } from "vitest";
import { flagGuardrailError, type Item } from "./kinds/_lib.ts";
import {
  canonExperiment,
  canonGuardrail,
  canonMetric,
  guardrailsError,
  metricError,
} from "./kinds/_metric.ts";
import { adapters } from "./kinds.ts";
import { plan } from "./plan.ts";

describe("metric checks (AJ-78)", () => {
  it("passes what the API passes and says what it would refuse", () => {
    expect(metricError({ event: "buy" }, "m")).toBeNull();
    expect(
      metricError({ event: "listing_created", kind: "count", windowSecs: 604800 }, "m"),
    ).toBeNull();
    expect(metricError({ event: "buy", kind: "sum", valueAttr: "revenue" }, "m")).toMatch(
      /sum of revenue needs a where on currency/,
    );
    expect(
      metricError(
        {
          event: "buy",
          kind: "sum",
          valueAttr: "revenue",
          where: [{ dim: "currency", op: "eq", value: "EUR" }],
        },
        "m",
      ),
    ).toBeNull();
    expect(metricError({ event: "s", kind: "retention" }, "m")).toMatch(/retention needs/);
    expect(
      metricError({ event: "s", kind: "retention", retention: { fromDay: 14, toDay: 7 } }, "m"),
    ).toMatch(/fromDay < toDay/);
    expect(metricError({ event: "pay", kind: "funnel" }, "m")).toMatch(/needs after/);
    expect(metricError({ event: "buy", windowSecs: 10 }, "m")).toMatch(/windowSecs/);
    expect(metricError({ event: "buy", kind: "median" }, "m")).toMatch(/kind must be one of/);
  });
});

describe("guardrail checks (AJ-81)", () => {
  it("accepts a rise on a count metric and the legacy drop", () => {
    expect(
      guardrailsError([
        {
          metric: { event: "refund", kind: "count" },
          direction: "rise",
          max_change_pct: 10,
          min_exposed: 100,
        },
        { event: "checkout", max_drop_pct: 5 },
      ]),
    ).toBeNull();
  });
  it("refuses out-of-range limits, a funnel, a short minimum and duplicates", () => {
    expect(guardrailsError([{ event: "a", direction: "rise", max_change_pct: 20000 }])).toMatch(
      /max_change_pct/,
    );
    expect(guardrailsError([{ event: "a", max_drop_pct: 101 }])).toMatch(/max_drop_pct/);
    expect(
      guardrailsError([
        { metric: { event: "a", kind: "funnel", after: { event: "b" } }, max_drop_pct: 5 },
      ]),
    ).toMatch(/funnel/);
    expect(guardrailsError([{ event: "a", max_drop_pct: 5, min_exposed: 10 }])).toMatch(
      /min_exposed/,
    );
    expect(
      guardrailsError([
        { event: "a", max_drop_pct: 5 },
        { event: "a", max_drop_pct: 9 },
      ]),
    ).toMatch(/duplicate/);
    expect(
      guardrailsError([
        { event: "a", max_drop_pct: 5 },
        { event: "a", direction: "rise", max_change_pct: 9 },
      ]),
    ).toBeNull();
    expect(flagGuardrailError({ guardrails: [{ event: "a", max_drop_pct: 0 }] })).toMatch(
      /above 0/,
    );
  });
});

describe("experiments in the config file", () => {
  const live = {
    id: "e1",
    name: "t",
    flagKey: "f",
    primaryMetric: "listing_created",
    primaryMetricSpec: {
      key: "listing_created",
      event: "listing_created",
      where: [],
      kind: "count",
      windowSecs: 604800,
    },
    secondaryMetrics: [
      { key: "session_start", event: "session_start", where: [], kind: "conversion" },
    ],
    guardrails: [
      {
        event: "refund",
        direction: "rise",
        maxChangePct: 10,
        minExposed: 100,
        metric: { key: "refund", event: "refund", where: [], kind: "count" },
      },
      { event: "checkout", max_drop_pct: 5, maxDropPct: 5 },
    ],
  };
  it("compares a plain conversion as its event name", () => {
    expect(canonMetric({ event: "buy", kind: "conversion", where: [] })).toBe("buy");
    expect(canonMetric({ event: "buy", value_attr: "attr.x", kind: "sum" })).toEqual({
      event: "buy",
      kind: "sum",
      valueAttr: "attr.x",
    });
    expect(canonGuardrail({ event: "x", maxDropPct: 5 })).toEqual({ event: "x", max_drop_pct: 5 });
  });
  it("sees no change when the file says what the API returns", () => {
    const desired = {
      name: "t",
      flagKey: "f",
      primaryMetric: { event: "listing_created", kind: "count", windowSecs: 604800 },
      secondaryMetrics: [{ event: "session_start" }],
      guardrails: [
        {
          metric: { event: "refund", kind: "count" },
          direction: "rise",
          maxChangePct: 10,
          minExposed: 100,
        },
        { event: "checkout", max_drop_pct: 5 },
      ],
    } as unknown as Item;
    const liveItem = { ...canonExperiment(live), name: "t" } as Item;
    expect(plan({ experiments: [desired] }, { experiments: [liveItem] })).toEqual([]);
    const changed = {
      ...desired,
      primaryMetric: { event: "listing_created", kind: "count", windowSecs: 3600 },
    } as Item;
    const p = plan({ experiments: [changed] }, { experiments: [liveItem] });
    expect(p[0]?.op).toBe("update");
  });
  it("fails a bad metric before the plan", () => {
    const check = adapters.experiments.check as (r: Record<string, unknown>) => void;
    expect(() =>
      check({ primaryMetric: { event: "buy", kind: "sum", valueAttr: "revenue" } }),
    ).toThrow(/where on currency/);
    expect(() =>
      check({ primaryMetric: "buy", guardrails: [{ event: "a", max_drop_pct: 0 }] }),
    ).toThrow(/above 0/);
    expect(() =>
      check({ primaryMetric: "buy", secondaryMetrics: [{ event: "s", kind: "retention" }] }),
    ).toThrow(/retention needs/);
    expect(() => check({ primaryMetric: "buy" })).not.toThrow();
  });
});
