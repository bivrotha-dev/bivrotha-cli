import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { LOOKALIKE_HELP, queryBody, urlMapBody } from "./lookalike.ts";

describe("lookalike landing and URL map (RC-98)", () => {
  it("--landing-* flags go into the context, over what --context holds", () => {
    const b = queryBody(
      parseArgs([
        "lookalike",
        "query",
        "--context",
        '{"localHour":9,"landingCategory":"old"}',
        "--landing-item",
        "sku1",
        "--landing-category",
        "lifestyle.fashion",
        "--landing-owner",
        "shop_9",
      ]),
    );
    expect(b.context).toEqual({
      localHour: 9,
      landingItemId: "sku1",
      landingCategory: "lifestyle.fashion",
      landingOwner: "shop_9",
    });
  });

  it("no landing flag leaves the context alone", () => {
    expect(queryBody(parseArgs(["lookalike", "query", "--account-id", "u"]))).toEqual({
      subject: { accountId: "u" },
    });
  });

  it("url-map set sends the rules of --data, and asks for them", () => {
    const rules = [{ pattern: "/listing/{itemId}" }, { pattern: "/sale/*", category: "lifestyle" }];
    expect(
      urlMapBody(parseArgs(["lookalike", "url-map", "set", "--data", JSON.stringify({ rules })])),
    ).toEqual({ rules });
    expect(() => urlMapBody(parseArgs(["lookalike", "url-map", "set", "--data", "{}"]))).toThrow(
      /url-map set/,
    );
  });

  it("the help names the url-map commands and the session events", () => {
    for (const w of [
      "url-map get",
      "url-map set",
      "url-map test <url>",
      "--landing-item",
      "followed_owner",
    ])
      expect(LOOKALIKE_HELP).toContain(w);
  });
});
