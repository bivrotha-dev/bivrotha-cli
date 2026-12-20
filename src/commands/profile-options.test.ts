import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { groupFilters, sectionOptions } from "./lookup.ts";

const mem = (): Secrets => {
  const m: Record<string, string> = {};
  return {
    kind: "memory",
    get: (k) => m[k],
    set: (k, v) => {
      m[k] = v;
    },
    delete: (k) => void delete m[k],
  };
};
const urls: string[] = [];
const f = (async (url: string) => {
  urls.push(url);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify({ known: false, groups: [] }),
  };
}) as unknown as typeof fetch;
const io = { out: () => undefined, err: () => undefined };
const env = {
  BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
  CI: "1",
  BIVROTHA_PROPERTY_ID: "p1",
  BIVROTHA_API_KEY: "bvk_x",
};
const bv = (argv: string[]) =>
  run([...argv, "--json", "--token", "t"], io, { env, secrets: mem(), tty: false, fetch: f });
const q = () => new URL(urls.at(-1) ?? "http://x").searchParams;

describe("profile get section options (PF-6)", () => {
  it("sends the four options as the API's query parameters", async () => {
    expect(
      await bv([
        "profile",
        "get",
        "u1",
        "--include",
        "interests",
        "--interests-limit=5",
        "--interests-prefix=private/brand/",
        "--min-score=0.25",
        "--last-events-limit=50",
      ]),
    ).toBe(EXIT.OK);
    expect(urls.at(-1)).toMatch(/\/v1\/profiles\/u1\?/);
    expect(q().get("include")).toBe("interests");
    expect(q().get("interests.limit")).toBe("5");
    expect(q().get("interests.prefix")).toBe("private/brand/");
    expect(q().get("interests.minScore")).toBe("0.25");
    expect(q().get("lastEvents.limit")).toBe("50");
  });

  it("refuses bad values before calling anything", async () => {
    const before = urls.length;
    for (const bad of [
      "--interests-limit=0",
      "--interests-limit=501",
      "--interests-limit=x",
      "--min-score=2",
      "--min-score=",
      "--last-events-limit=51",
      "--interests-prefix=a,b,c,d,e,f,g,h,i,j,k",
    ])
      expect(await bv(["profile", "get", "u1", bad]), bad).toBe(EXIT.USAGE);
    expect(urls.length).toBe(before);
  });

  it("a flag with no value is a usage error, not an ignored option", () => {
    expect(() => sectionOptions(parseArgs(["profile", "get", "u1", "--interests-limit"]))).toThrow(
      /needs a value/,
    );
    expect(sectionOptions(parseArgs(["profile", "get", "u1"]))).toEqual({});
  });
});

describe("property and interest context options (MK-5, MK-6)", () => {
  const P = "6f1c2d3e-0000-4000-8000-000000000002";
  it("maps --scope-property to property and --interest-context to interestContext", () => {
    expect(
      sectionOptions(
        parseArgs(["profile", "get", "u1", "--scope-property", P, "--interest-context", "sell"]),
      ),
    ).toEqual({ property: P, interestContext: "sell" });
  });
  it("refuses a property that is not an id and a context that is not one", () => {
    expect(() =>
      sectionOptions(parseArgs(["profile", "get", "u1", "--scope-property", "shop"])),
    ).toThrow(/property id/);
    expect(() =>
      sectionOptions(parseArgs(["profile", "get", "u1", "--interest-context", "none"])),
    ).toThrow(/buy, sell, source or all/);
  });
});

describe("computed trait set option (MK-92)", () => {
  it("maps --set to set and refuses a name that is not one", () => {
    expect(sectionOptions(parseArgs(["profile", "get", "u1", "--set", "listing_priors"]))).toEqual({
      set: "listing_priors",
    });
    expect(() => sectionOptions(parseArgs(["profile", "get", "u1", "--set", "Listing Priors"]))).toThrow(
      /set name/,
    );
  });
});

describe("group list filters (PF-27)", () => {
  it("sends kind, member, role and trait filters", async () => {
    expect(
      await bv([
        "group",
        "list",
        "--kind=store",
        "--member=account:42",
        "--role=staff",
        "--trait=plan=pro,team",
        "--trait=region=eu",
        "--sort=-members",
      ]),
    ).toBe(EXIT.OK);
    expect(urls.at(-1)).toMatch(/\/v1\/groups\?/);
    expect(q().get("kind")).toBe("store");
    expect(q().get("member")).toBe("account:42");
    expect(q().get("role")).toBe("staff");
    expect(q().get("filter[trait.plan]")).toBe("pro,team");
    expect(q().get("filter[trait.region]")).toBe("eu");
    expect(q().get("sort")).toBe("-members");
  });

  it("refuses a role without a member and malformed or too many traits", async () => {
    const before = urls.length;
    expect(await bv(["group", "list", "--role=staff"])).toBe(EXIT.USAGE);
    expect(await bv(["group", "list", "--trait=plan"])).toBe(EXIT.USAGE);
    expect(await bv(["group", "list", "--trait=plan="])).toBe(EXIT.USAGE);
    expect(
      await bv(["group", "list", "--trait=a=1", "--trait=b=1", "--trait=c=1", "--trait=d=1"]),
    ).toBe(EXIT.USAGE);
    expect(urls.length).toBe(before);
    expect(groupFilters(parseArgs(["group", "list"]))).toEqual({});
  });
});

describe("profile changes --kinds (CS-22)", () => {
  it("sends the kinds as the API's query parameter", async () => {
    expect(
      await bv(["profile", "changes", "--subject", "acct-9", "--kinds", "consent_changed"]),
    ).toBe(EXIT.OK);
    const u = new URL(urls.at(-1) ?? "http://x");
    expect(u.pathname).toBe("/v1/profiles/changes");
    expect(q().get("kinds")).toBe("consent_changed");
    expect(q().get("subject")).toBe("acct-9");
  });
  it("sends nothing when the flag is absent and refuses a flag with no value", async () => {
    await bv(["profile", "changes"]);
    expect(q().has("kinds")).toBe(false);
    expect(await bv(["profile", "changes", "--kinds"])).toBe(EXIT.USAGE);
  });
});

describe("read your own write flags (PF-7)", () => {
  it("--after-event and --wait-ms become afterEvent and waitMs", () => {
    expect(
      sectionOptions(
        parseArgs(["profile", "get", "u1", "--after-event", "e1", "--wait-ms", "800"]),
      ),
    ).toEqual({ afterEvent: "e1", waitMs: "800" });
    expect(sectionOptions(parseArgs(["profile", "get", "u1", "--after-event", "e1"]))).toEqual({
      afterEvent: "e1",
    });
  });

  it("refuses a wait without an event and a wait past 2000", () => {
    expect(() => sectionOptions(parseArgs(["profile", "get", "u1", "--wait-ms", "5"]))).toThrow(
      /--after-event/,
    );
    expect(() =>
      sectionOptions(
        parseArgs(["profile", "get", "u1", "--after-event", "e", "--wait-ms", "2001"]),
      ),
    ).toThrow(/0..2000/);
  });
});
