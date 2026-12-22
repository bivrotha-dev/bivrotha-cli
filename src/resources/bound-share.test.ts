import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import type { Client } from "../http.ts";
import { RESOURCES, runResource } from "../resources.ts";

const defined = <T>(v: T | null | undefined): T => v as T;

const call = async (argv: string[]) => {
  const calls: unknown[][] = [];
  const c = { ctx: { org: "o1" }, mgmt: async (...a: unknown[]) => calls.push(a) };
  const r = defined(RESOURCES.find((x) => x.name === argv[0]));
  await runResource(c as unknown as Client, r, parseArgs(argv));
  return calls[0];
};

describe("share --bind (bound public links)", () => {
  it("--bind, --k-min, --expires and --label become the body", async () => {
    expect(
      await call([
        "reports",
        "share",
        "r1",
        "--bind",
        "touchType=partner",
        "--bind",
        "touchId=srv_42",
        "--k-min",
        "10",
        "--expires",
        "30d",
        "--label",
        "Partner 42",
      ]),
    ).toEqual([
      "POST",
      "analytics/reports/r1/share",
      {
        query: {},
        body: {
          orgId: "o1",
          bind: { touchType: "partner", touchId: "srv_42" },
          kMin: 10,
          expiresInDays: 30,
          label: "Partner 42",
        },
      },
    ]);
  });
  it("a plain share still sends only the org and --data", async () => {
    expect(await call(["dashboards", "share", "d1", "--data", '{"expiresInDays":7}'])).toEqual([
      "POST",
      "analytics/dashboards/d1/share",
      { query: {}, body: { orgId: "o1", expiresInDays: 7 } },
    ]);
  });
  it("a floor under 5, a bad bind and a bad expiry are usage errors", async () => {
    await expect(call(["reports", "share", "r1", "--k-min", "3"])).rejects.toThrow(/5 to 1000/);
    await expect(call(["reports", "share", "r1", "--bind", "group"])).rejects.toThrow(/key=value/);
    await expect(call(["reports", "share", "r1", "--expires", "400d"])).rejects.toThrow(
      /1d to 365d/,
    );
  });
});
