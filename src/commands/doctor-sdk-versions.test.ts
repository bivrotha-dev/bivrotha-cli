import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { type Ctx, resolveCtx } from "../ctx.ts";
import { type SdkVersionRow, sdkVersionCheck } from "./doctor-sdk-versions.ts";

const row = (over: Partial<SdkVersionRow>): SdkVersionRow => ({
  sdk: "bivrotha-js",
  version: "0.4.1",
  events: 90,
  share: 0.9,
  status: "ok",
  minSupported: "0.2.0",
  recommended: "0.4.1",
  kind: "sdk",
  ...over,
});
const fetcher = (status: number, body: unknown) => {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(url);
    const text = JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: { get: () => "application/json" },
      text: async () => text,
    };
  }) as unknown as typeof fetch;
  return { f, urls };
};
const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  ...resolveCtx(parseArgs([]), {}, { profiles: {} }),
  token: "t",
  org: "o1",
  ...over,
});
const answer = (versions: SdkVersionRow[]) => fetcher(200, { windowDays: 1, versions });

describe("doctor: sdk versions check (DX-56)", () => {
  it("passes when nothing is behind, and lists the versions with their share", async () => {
    const node = row({ sdk: "bivrotha-node", version: "0.4.0", share: 0.1 });
    const { f, urls } = answer([row({}), node]);
    const c = await sdkVersionCheck(ctx({ property: "p1" }), f);
    expect(c).toMatchObject({ check: "sdk versions", status: "pass" });
    expect(c.detail).toContain("bivrotha-js@0.4.1 (90.0% of events)");
    expect(urls[0]).toContain("/sdk-versions");
    expect(urls[0]).toContain("days=1");
    expect(urls[0]).toContain("propertyId=p1");
  });

  it("warns below the recommended version and names it", async () => {
    const { f } = answer([row({ version: "0.3.0", status: "update_recommended", share: 0.5 })]);
    const c = await sdkVersionCheck(ctx(), f);
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("bivrotha-js@0.3.0 (50.0% of events) is below the recommended");
  });

  it("fails below the minimum or when a version is disabled", async () => {
    const low = await sdkVersionCheck(
      ctx(),
      answer([row({ version: "0.1.0", status: "below_min_supported", share: 0.004 })]).f,
    );
    expect(low.status).toBe("fail");
    expect(low.detail).toContain("below the minimum supported 0.2.0");
    expect(low.detail).toContain("0.40%");
    const off = await sdkVersionCheck(ctx(), answer([row({ status: "disabled" })]).f);
    expect(off.status).toBe("fail");
    expect(off.detail).toContain("is disabled");
  });

  it("ignores source names, and skips without a token, an org or a route", async () => {
    const src = row({ sdk: "connector-feed", version: "", kind: "source", status: "ok" });
    expect((await sdkVersionCheck(ctx(), answer([src]).f)).detail).toContain("no SDK sent events");
    expect((await sdkVersionCheck(ctx({ token: undefined }), answer([]).f)).status).toBe("skip");
    expect((await sdkVersionCheck(ctx({ org: undefined }), answer([]).f)).status).toBe("skip");
    const gone = await sdkVersionCheck(ctx(), fetcher(404, { error: "not_found" }).f);
    expect(gone.status).toBe("skip");
  });
});
