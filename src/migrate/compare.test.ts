import { describe, expect, it } from "vitest";
import { parseCsv } from "../import/vendors.ts";
import { type Cell, type Counters, compare, median, parseCounts, summaryLine } from "./compare.ts";

const days = (n: number) =>
  Array.from({ length: n }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
const series = (event: string, perDay: number[]): Cell[] =>
  perDay.map((count, i) => ({ event, day: days(perDay.length)[i] as string, count }));
const usage = (event: string, c: Partial<Counters>): Counters => ({
  event,
  accepted: 0,
  quarantined: 0,
  droppedConsent: 0,
  rejected: 0,
  ...c,
});
const cause = (r: ReturnType<typeof compare>, ev: string) =>
  r.events.find((e) => e.event === ev)?.cause;

describe("migrate compare (IN-64)", () => {
  it("matching counts are ok, ratio 1, and the comparison passes", () => {
    const t = [...series("page_view", [100, 100, 100]), ...series("signup", [10, 12, 9])];
    const r = compare({ theirs: t, ours: t });
    expect(r.ok).toBe(true);
    expect(r.events.map((e) => e.cause)).toEqual(["ok", "ok"]);
    expect(r.events[0]?.days[0]).toEqual({ day: "2026-12-01", ours: 100, theirs: 100, ratio: 1 });
    expect(r.baseline).toBe(1);
    expect(r.split.gap).toBe(0);
  });

  it("a uniform gap that consent explains is consent, and does not fail", () => {
    const theirs = [...series("page_view", [1000, 1000]), ...series("signup", [100, 100])];
    const ours = [...series("page_view", [840, 840]), ...series("signup", [84, 84])];
    const r = compare({
      theirs,
      ours,
      usage: [
        usage("page_view", { accepted: 1680, droppedConsent: 320 }),
        usage("signup", { accepted: 168, droppedConsent: 32 }),
      ],
    });
    expect(r.events.map((e) => e.cause)).toEqual(["consent", "consent"]);
    expect(r.ok).toBe(true);
    expect(r.split).toMatchObject({ consent: 352, quarantine: 0, unexplained: 0, gap: 352 });
    expect(r.baseline).toBeCloseTo(0.84, 2);
    expect(r.events.every((e) => !e.outlier)).toBe(true);
  });

  it("an event far from the others with quarantined events is quarantine, with the tail command", () => {
    const theirs = [...series("page_view", [100, 100, 100]), ...series("checkout", [50, 50, 50])];
    const ours = [...series("page_view", [98, 99, 100]), ...series("checkout", [20, 20, 20])];
    const r = compare({
      theirs,
      ours,
      usage: [usage("checkout", { accepted: 60, quarantined: 90 })],
    });
    const x = r.events.find((e) => e.event === "checkout");
    expect(x?.cause).toBe("quarantine");
    expect(x?.outlier).toBe(true);
    expect(x?.next).toContain("bivrotha events tail --name checkout --status quarantined");
    expect(r.ok).toBe(false);
    expect(r.split.quarantine).toBe(90);
  });

  it("a gap no counter names is a missing call site", () => {
    const theirs = [...series("page_view", [100, 100]), ...series("checkout", [50, 50])];
    const ours = [...series("page_view", [100, 100]), ...series("checkout", [10, 12])];
    const r = compare({ theirs, ours, usage: [usage("checkout", { accepted: 22 })] });
    expect(cause(r, "checkout")).toBe("missing_call_site");
    expect(r.split.unexplained).toBe(78);
    expect(r.ok).toBe(false);
  });

  it("rejected and transformation drops are named by their counters", () => {
    const theirs = [...series("a", [100]), ...series("b", [100])];
    const ours = [...series("a", [60]), ...series("b", [70])];
    const r = compare({
      theirs,
      ours,
      usage: [
        usage("a", { accepted: 60, rejected: 40 }),
        usage("b", { accepted: 70, droppedByTransform: 30 }),
      ],
    });
    expect(cause(r, "a")).toBe("rejected");
    expect(cause(r, "b")).toBe("dropped_by_transform");
    expect(r.split).toMatchObject({ rejected: 40, transform: 30, unexplained: 0 });
  });

  it("counters that together close the gap name it by the largest one", () => {
    const r = compare({
      theirs: series("a", [100]),
      ours: series("a", [70]),
      usage: [usage("a", { accepted: 70, droppedConsent: 20, quarantined: 10 })],
    });
    expect(cause(r, "a")).toBe("consent");
    expect(r.split).toMatchObject({ consent: 20, quarantine: 10, unexplained: 0 });
  });

  it("more than the old tool counted is duplicates", () => {
    const r = compare({ theirs: series("a", [100, 100]), ours: series("a", [190, 200]) });
    expect(cause(r, "a")).toBe("duplicates");
    expect(r.split.extra).toBe(190);
    expect(r.ok).toBe(false);
  });

  it("an event the old tool has and Bivrotha lacks is unmapped; --map renames it", () => {
    const theirs = series("Signed Up", [10, 10]);
    const ours = series("signup_completed", [10, 10]);
    const r = compare({ theirs, ours });
    expect(cause(r, "Signed Up")).toBe("unmapped");
    expect(r.events[0]?.absentOn).toBe("ours");
    expect(r.events[0]?.next).toContain("--map Signed Up=");
    const m = compare({ theirs, ours, map: { "Signed Up": "signup_completed" } });
    expect(m.events[0]?.event).toBe("signup_completed");
    expect(m.events[0]?.cause).toBe("ok");
    expect(m.ok).toBe(true);
  });

  it("events only Bivrotha counted are listed and never fail the comparison", () => {
    const t = series("a", [5]);
    const r = compare({
      theirs: t,
      ours: t,
      usage: [usage("a", { accepted: 5 }), usage("internal_ping", { accepted: 7 })],
    });
    expect(r.oursOnly).toEqual([{ event: "internal_ping", accepted: 7 }]);
    expect(r.ok).toBe(true);
  });

  it("the tolerance and the window decide", () => {
    const theirs = series("a", [100, 100, 100]);
    const ours = series("a", [90, 90, 90]);
    expect(compare({ theirs, ours, tolerance: 0.05 }).events[0]?.cause).toBe("missing_call_site");
    expect(compare({ theirs, ours, tolerance: 0.15 }).events[0]?.cause).toBe("ok");
    const cut = compare({ theirs, ours, start: "2026-12-02", end: "2026-12-02" });
    expect(cut.events[0]?.days).toHaveLength(1);
    expect(cut.events[0]?.theirs).toBe(100);
  });

  it("sums a day listed twice, and compares uniques on request", () => {
    const theirs: Cell[] = [
      { event: "a", day: "2026-12-01", count: 5, uniques: 3 },
      { event: "a", day: "2026-12-01", count: 5, uniques: 2 },
    ];
    const ours: Cell[] = [{ event: "a", day: "2026-12-01", count: 10, uniques: 6 }];
    const r = compare({ theirs, ours, uniques: true });
    expect(r.events[0]?.days).toEqual([{ day: "2026-12-01", ours: 10, theirs: 10, ratio: 1 }]);
    expect(r.events[0]?.uniques).toEqual({ ours: 6, theirs: 5, ratio: 1.2 });
  });

  it("median and the summary line", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    const r = compare({
      theirs: series("a", [100]),
      ours: series("a", [80]),
      usage: [usage("a", { accepted: 80, droppedConsent: 20 })],
    });
    expect(summaryLine(r)).toContain("gap 20 events (an estimate");
    expect(summaryLine(r)).toContain("consent 20 (100%)");
  });
});

describe("parseCounts", () => {
  it("reads the neutral CSV, with uniques", () => {
    const rows = parseCounts(
      "event,day,count,uniques\nsignup,2026-12-01,10,7\nsignup,2026-12-02,11,8\n",
      parseCsv,
    );
    expect(rows).toEqual([
      { event: "signup", day: "2026-12-01", count: 10, uniques: 7 },
      { event: "signup", day: "2026-12-02", count: 11, uniques: 8 },
    ]);
  });
  it("reads NDJSON and a JSON array, and a tool's own column names", () => {
    expect(
      parseCounts(
        '{"event":"a","day":"2026-12-01","count":3}\n{"event":"a","day":"2026-12-02","count":4}',
        parseCsv,
      ),
    ).toHaveLength(2);
    expect(parseCounts('[{"event":"a","day":"2026-12-01","count":3}]', parseCsv)).toHaveLength(1);
    const native = parseCounts(
      "Event Type,Date,Totals\nsignup,2026-12-01 00:00:00,12\n",
      parseCsv,
      {
        event: ["event type"],
        day: ["date"],
        count: ["totals"],
      },
    );
    expect(native).toEqual([{ event: "signup", day: "2026-12-01", count: 12 }]);
    expect(
      parseCounts("event name,date,event count\nlogin,20261203,4\n", parseCsv, {
        event: ["event name"],
        day: ["date"],
        count: ["event count"],
      })[0]?.day,
    ).toBe("2026-12-03");
  });
  it("says which row is wrong", () => {
    expect(() => parseCounts("event,day,count\nsignup,yesterday,3\n", parseCsv)).toThrow("row 1");
    expect(() => parseCounts("event,day,count\nsignup,2026-12-01,many\n", parseCsv)).toThrow(
      "count",
    );
  });
});
