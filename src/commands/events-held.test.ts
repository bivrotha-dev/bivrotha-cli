import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { heldFilter, heldIds, heldQuery, heldSelector } from "./events-held.ts";

const p = (...argv: string[]) => parseArgs(["events", ...argv]);

describe("events held / replay / discard (EV-37)", () => {
  it("maps the flags to the held-event filter and the page", () => {
    const a = p(
      "held",
      "--state",
      "quarantined",
      "--reason",
      "policy:",
      "--name",
      "purchase",
      "--source",
      "web",
      "--from",
      "2026-12-19T10:00:00Z",
      "--limit",
      "50",
    );
    expect(heldFilter(a, "prop")).toEqual({
      propertyId: "prop",
      state: "quarantined",
      reason: "policy:",
      eventName: "purchase",
      source: "web",
      from: "2026-12-19T10:00:00Z",
    });
    expect(heldQuery(a)).toMatchObject({ limit: "50", reason: "policy:" });
  });

  it("takes ids from --ids and from arguments, once each", () => {
    expect(heldIds(p("replay", "a", "b", "--ids", "b, c"))).toEqual(["b", "c", "a"]);
  });

  it("names events by id or by filter, never both and never neither", () => {
    expect(heldSelector(p("replay", "a", "b"), "use", "prop")).toEqual({ ids: ["a", "b"] });
    expect(heldSelector(p("replay", "--reason", "policy:"), "use", "prop")).toEqual({
      filter: { propertyId: "prop", reason: "policy:" },
    });
    expect(heldSelector(p("replay", "--all"), "use")).toEqual({ filter: { state: "failed" } });
    expect(() => heldSelector(p("replay"), "use", "prop")).toThrow(/usage/);
    expect(() => heldSelector(p("replay", "a", "--reason", "x"), "use")).toThrow(/not both/);
  });
});
