import { describe, expect, it } from "vitest";
import { adapters } from "./kinds.ts";

const churn = { kind: "score_moved", name: "likely_to_churn", crosses: 0.7 };

describe("destinations: profile change filters in events (IN-47)", () => {
  const view = (d: Record<string, unknown>) => adapters.destinations.view?.(d) ?? d;

  it("shows the object entries of events as changeFilters, the way the API answers them", () => {
    expect(
      view({ name: "x", catalogId: "webhook.signed", events: ["page_*", churn] }),
    ).toMatchObject({
      events: ["page_*"],
      changeFilters: [churn],
    });
  });

  it("joins entries written as changeFilters with those written in events", () => {
    const other = { kind: "preference_changed", key: "email_marketing" };
    expect(
      view({ name: "x", catalogId: "webhook.signed", events: [churn], changeFilters: [other] }),
    ).toMatchObject({
      events: [],
      changeFilters: [other, churn],
    });
  });

  it("leaves a destination without events alone", () => {
    expect(view({ name: "x", catalogId: "webhook.signed" })).not.toHaveProperty("events");
  });
});
