import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";

const secrets: Secrets = {
  kind: "memory",
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

type Reply = (url: URL) => unknown;

/** A fetch answering GET analytics/series and usage from per-event daily counts. */
function cli(series: Record<string, number[]>, usage: unknown[] = []) {
  const calls: URL[] = [];
  const f = async (url: string) => {
    const u = new URL(url);
    calls.push(u);
    const reply: Reply = (x) => {
      if (x.pathname.endsWith("/analytics/series")) {
        const counts = series[x.searchParams.get("event") ?? ""] ?? [];
        return {
          points: counts.map((count, i) => ({
            bucket: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
            dim: "",
            count,
            uniques: null,
          })),
          rolledUpTo: null,
        };
      }
      return { rows: usage };
    };
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(reply(u)),
    };
  };
  const out: string[] = [];
  const err: string[] = [];
  const bv = (argv: string[]) =>
    run(
      argv,
      { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) },
      {
        env: {
          BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
          CI: "1",
          BIVROTHA_TOKEN: "t",
          BIVROTHA_ORG: "o1",
        },
        secrets,
        tty: false,
        fetch: f as unknown as typeof fetch,
      },
    );
  return { bv, calls, out, err };
}

const csv = (rows: string[]) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-migrate-")), "old.csv");
  writeFileSync(p, `event,day,count\n${rows.join("\n")}\n`);
  return p;
};
const rows = (event: string, counts: number[]) =>
  counts.map((c, i) => `${event},2026-12-${String(i + 1).padStart(2, "0")},${c}`);

describe("migrate compare (IN-64)", () => {
  it("exits 0 and says so when the counts match", async () => {
    const c = cli({ signup: [10, 12, 9], page_view: [100, 100, 100] });
    const file = csv([...rows("signup", [10, 12, 9]), ...rows("page_view", [100, 100, 100])]);
    const code = await c.bv([
      "migrate",
      "compare",
      "--counts",
      file,
      "--start",
      "2026-12-01",
      "--end",
      "2026-12-03",
    ]);
    expect(code).toBe(EXIT.OK);
    expect(c.out.join("")).toContain("result: within tolerance");
    const series = c.calls.filter((u) => u.pathname.endsWith("/analytics/series"));
    expect(series.map((u) => u.searchParams.get("event")).sort()).toEqual(["page_view", "signup"]);
    expect(series[0]?.searchParams.get("grain")).toBe("day");
    expect(series[0]?.searchParams.get("from")).toBe("2026-12-01");
    expect(series[0]?.searchParams.get("to")).toBe("2026-12-03");
    expect(c.calls.some((u) => u.pathname.endsWith("/usage"))).toBe(true);
  });

  it("flags the far-off event, prints the split and exits 1; -o json has the documented shape", async () => {
    const usage = [
      {
        propertyId: "p",
        eventName: "checkout",
        accepted: 30,
        quarantined: 120,
        droppedConsent: 0,
        rejected: 0,
        droppedByTransform: 0,
      },
    ];
    const mk = () => cli({ page_view: [100, 100, 100], checkout: [10, 10, 10] }, usage);
    const files = csv([...rows("page_view", [100, 100, 100]), ...rows("checkout", [50, 50, 50])]);
    const t = mk();
    expect(await t.bv(["migrate", "compare", "--counts", files])).toBe(EXIT.ERROR);
    expect(t.out.join("")).toContain("quarantine");
    expect(t.out.join("")).toContain("bivrotha events tail --name checkout --status quarantined");
    expect(t.out.join("")).toContain("OUTSIDE tolerance");
    const j = mk();
    expect(await j.bv(["migrate", "compare", "--counts", files, "-o", "json"])).toBe(EXIT.ERROR);
    const body = JSON.parse(j.out.join("")) as {
      events: {
        event: string;
        cause: string;
        days: { day: string; ours: number; theirs: number; ratio: number }[];
      }[];
      split: Record<string, number>;
    };
    expect(body.events.find((e) => e.event === "checkout")?.cause).toBe("quarantine");
    expect(body.events.find((e) => e.event === "page_view")?.days[0]).toEqual({
      day: "2026-12-01",
      ours: 100,
      theirs: 100,
      ratio: 1,
    });
    expect(body.split).toMatchObject({ consent: 0, quarantine: 120, rejected: 0, unexplained: 0 });
  });

  it("--map renames an event, --property filters, CSV output is one row per day", async () => {
    const c = cli({ signup_completed: [10, 10] });
    const file = csv(rows("Signed Up", [10, 10]));
    const prop = "4e2d1c0b-9a8f-4e7d-b6c5-a4b3c2d1e0f9";
    expect(
      await c.bv([
        "migrate",
        "compare",
        "--counts",
        file,
        "--map",
        "Signed Up=signup_completed",
        "--property",
        prop,
        "-o",
        "csv",
      ]),
    ).toBe(EXIT.OK);
    expect(c.calls[0]?.searchParams.get("event")).toBe("signup_completed");
    expect(c.calls[0]?.searchParams.get("propertyId")).toBe(prop);
    expect(c.out.join("").split("\n")[0]).toBe("event,day,ours,theirs,ratio");
  });

  it("reads a tool's native columns with --from, and rejects bad input", async () => {
    const p = join(mkdtempSync(join(tmpdir(), "bv-migrate-")), "native.csv");
    writeFileSync(p, "Event Type,Date,Totals\nsignup,2026-12-01,10\n");
    expect(
      await cli({ signup: [10] }).bv(["migrate", "compare", "--counts", p, "--from", "amplitude"]),
    ).toBe(EXIT.OK);
    expect(await cli({}).bv(["migrate", "compare"])).toBe(EXIT.USAGE);
    for (const bad of [
      ["--from", "nope"],
      ["--tolerance", "2"],
      ["--start", "yesterday"],
    ]) {
      const c = cli({});
      const code = await c.bv(["migrate", "compare", "--counts", csv(rows("a", [1])), ...bad]);
      expect([bad.join(" "), code]).toEqual([bad.join(" "), EXIT.USAGE]);
      expect(c.err.join("")).toContain("usage:");
    }
    expect(await cli({}).bv(["migrate", "compare", "--counts", csv(["a,not-a-day,1"])])).toBe(
      EXIT.INVALID,
    );
  });
});
