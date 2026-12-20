import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Ctx, Secrets } from "../ctx.ts";
import { readinessChecks } from "./doctor.ts";
import { readinessText } from "./readiness.ts";

const mem = (): Secrets => ({
  kind: "memory",
  get: () => undefined,
  set: () => {},
  delete: () => {},
});

const step = (id: string, ok: boolean | null, extra: object = {}) => ({
  id,
  order: 1,
  title: id,
  ok,
  manual: ok === null,
  detail: `${id} detail`,
  fixUrl: `https://app.test/fix/${id}`,
  docsUrl: "https://docs.test/x",
  ...extra,
});
const steps = [step("api_reachable", true), step("dpa_signed", false), step("manual", null)];
const body = (ready: boolean) => ({
  propertyId: "p1",
  ready,
  done: ready ? 3 : 1,
  total: 3,
  checkedAt: "2026-12-19T00:00:00.000Z",
  steps: ready ? steps.map((s) => ({ ...s, ok: s.manual ? null : true })) : steps,
});

const harness = (answer: unknown) => {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(answer),
    };
  }) as unknown as typeof fetch;
  const out: string[] = [];
  const bv = (argv: string[]) =>
    run(
      [...argv, "--token", "t", "--api", "https://app.test"],
      { out: (s) => void out.push(s), err: () => undefined },
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1", BIVROTHA_PROPERTY_ID: "p1" },
        secrets: mem(),
        tty: false,
        fetch: f,
      },
    );
  return { urls, out, bv };
};

describe("bivrotha readiness", () => {
  it("prints the steps as JSON and exits 0 without --strict", async () => {
    const h = harness(body(false));
    expect(await h.bv(["readiness", "--json"])).toBe(EXIT.OK);
    expect(h.urls[0]).toContain("/api/v1/properties/p1/readiness");
    const got = JSON.parse(h.out.join(""));
    expect(got).toMatchObject({
      ready: false,
      steps: [{ id: "api_reachable" }, { id: "dpa_signed" }, { id: "manual" }],
    });
  });
  it("--strict exits 1 while a non-manual step is open, and 0 once ready", async () => {
    expect(await harness(body(false)).bv(["readiness", "--strict"])).toBe(EXIT.ERROR);
    expect(await harness(body(true)).bv(["readiness", "--strict"])).toBe(EXIT.OK);
  });
  it("the text form names each open step's fix page", async () => {
    const text = readinessText(body(false));
    expect(text).toContain("OPEN");
    expect(text).toContain("fix: https://app.test/fix/dpa_signed");
    expect(text).not.toContain("fix: https://app.test/fix/api_reachable");
    expect(text).toContain("1/3 done; 1 step(s) open.");
  });
  it("without a property it is a usage error", async () => {
    const never = (() => {
      throw new Error("no call expected");
    }) as unknown as typeof fetch;
    const code = await run(
      ["readiness", "--token", "t", "--json"],
      { out: () => undefined, err: () => undefined },
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: never,
      },
    );
    expect(code).toBe(EXIT.USAGE);
  });
});

describe("bivrotha open", () => {
  it("prints the dashboardUrl of the resource", async () => {
    const h = harness({ id: "p1", dashboardUrl: "https://app.test/properties/p1?orgId=o" });
    expect(await h.bv(["open", "property", "p1", "--json"])).toBe(EXIT.OK);
    expect(h.urls[0]).toContain("/api/v1/properties/p1");
    expect(JSON.parse(h.out.join(""))).toEqual({ url: "https://app.test/properties/p1?orgId=o" });
  });
  it("refuses an unknown kind and a resource without a link", async () => {
    expect(await harness({}).bv(["open", "widget", "x", "--json"])).toBe(EXIT.USAGE);
    const bare = harness({ id: "x" });
    expect(await bare.bv(["open", "property", "x", "--json"])).toBe(EXIT.NOT_FOUND);
  });
});

describe("doctor readiness section", () => {
  const ctx = {
    token: "t",
    org: "o",
    property: "p1",
    apiUrl: "https://app.test",
    warnings: [],
  } as unknown as Ctx;
  const fetchOf = (answer: unknown) =>
    (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(answer),
    })) as unknown as typeof fetch;
  it("warns on an open step, fails with strict, and skips the manual one", async () => {
    const warn = await readinessChecks(ctx, fetchOf(body(false)), false);
    expect(warn.map((c) => [c.check, c.status])).toEqual([
      ["readiness:api_reachable", "pass"],
      ["readiness:dpa_signed", "warn"],
      ["readiness:manual", "skip"],
    ]);
    expect(warn[1]?.detail).toContain("Fix: https://app.test/fix/dpa_signed");
    const strict = await readinessChecks(ctx, fetchOf(body(false)), true);
    expect(strict[1]?.status).toBe("fail");
  });
  it("skips when there is no property or the route is unreadable", async () => {
    const noProperty = await readinessChecks({ ...ctx, property: undefined }, fetchOf({}), true);
    expect(noProperty[0]?.status).toBe("skip");
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect((await readinessChecks(ctx, down, true))[0]).toMatchObject({
      check: "readiness",
      status: "skip",
    });
  });
});
