import { describe, expect, it } from "vitest";
import { camelDefinition } from "./kinds/journeys.ts";
import { adapters, type Ctx, type Item } from "./kinds.ts";
import { plan } from "./plan.ts";

const ID = "22222222-2222-2222-2222-222222222222";

const snake = {
  entry: { type: "segment", segment_id: "vip" },
  start: "wait_buy",
  reentry_secs: 60,
  quiet_hours: { start_hour: 22, end_hour: 7 },
  steps: {
    wait_buy: {
      type: "wait_event",
      event: "purchase",
      timeout_secs: 3600,
      on_event: "done",
      on_timeout: "pick_one",
    },
    pick_one: {
      type: "branch",
      cond: { type: "feature", key: "plan", equals: { min_value: 1 } },
      if_true: "done",
      if_false: "done",
    },
    done: { type: "exit" },
  },
};

/** What GET /journeys?case=camel returns for the same stored definition. */
const camel = {
  entry: { type: "segment", segmentId: "vip" },
  start: "wait_buy",
  reentrySecs: 60,
  quietHours: { startHour: 22, endHour: 7 },
  steps: {
    wait_buy: {
      type: "wait_event",
      event: "purchase",
      timeoutSecs: 3600,
      onEvent: "done",
      onTimeout: "pick_one",
    },
    pick_one: {
      type: "branch",
      cond: { type: "feature", key: "plan", equals: { min_value: 1 } },
      ifTrue: "done",
      ifFalse: "done",
    },
    done: { type: "exit" },
  },
};

function fake(live: Record<string, unknown>[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const ctx: Ctx = {
    org: "org-1",
    props: new Map(),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === "GET") return live;
      return path === "journeys" ? { id: ID } : {};
    },
  };
  return { ctx, calls };
}

describe("journeys config kind (AJ-32, AJ-33)", () => {
  it("renames keys to camelCase and leaves step names and values alone", () => {
    expect(camelDefinition(snake)).toEqual(camel);
    expect(camelDefinition(camel)).toEqual(camel);
  });

  it("renames the entries of a cap list and keeps destination names (AJ-52, AJ-46)", () => {
    const snakeDef = {
      frequency_cap: [
        { max: 1, per_secs: 60, channel: "sms" },
        { max: 2, per_secs: 90, category: "promo" },
      ],
      quiet_hours: { start_hour: 21, end_hour: 8, fallback_tz: "UTC" },
      steps: { m: { type: "send", on_fail: "x", destination_channels: { push_d: "push" } } },
    };
    expect(camelDefinition(snakeDef)).toEqual({
      frequencyCap: [
        { max: 1, perSecs: 60, channel: "sms" },
        { max: 2, perSecs: 90, category: "promo" },
      ],
      quietHours: { startHour: 21, endHour: 8, fallbackTz: "UTC" },
      steps: { m: { type: "send", onFail: "x", destinationChannels: { push_d: "push" } } },
    });
  });

  it("renames the recommend block and the lookalike sendAt of a send (RC-92, RC-110)", () => {
    const send = {
      type: "send",
      send_at: { lookalike: "best_send_hour", fallback_hour: 9 },
      recommend: { slot: "digest", min_items: 3, skip_if_not_personal: true },
    };
    const def = { steps: { d: send, e: { type: "send", send_at: "best_hour" } } };
    expect(camelDefinition(def)).toEqual({
      steps: {
        d: {
          type: "send",
          sendAt: { lookalike: "best_send_hour", fallbackHour: 9 },
          recommend: { slot: "digest", minItems: 3, skipIfNotPersonal: true },
        },
        e: { type: "send", sendAt: "best_hour" },
      },
    });
  });

  it("an explicit snake_case key wins over its camelCase twin, as on the server", () => {
    expect(camelDefinition({ reentry_secs: 5, reentrySecs: 9 })).toEqual({ reentrySecs: 5 });
  });

  it("reads the live journeys in camelCase", async () => {
    const { ctx, calls } = fake([{ id: ID, name: "vip", status: "live", definition: camel }]);
    await adapters.journeys.list(ctx, []);
    expect(calls).toEqual([{ method: "GET", path: "journeys?case=camel" }]);
  });

  it("a file in snake_case against a live camelCase definition plans no change", async () => {
    const { ctx } = fake([{ id: ID, name: "vip", status: "live", definition: camel }]);
    const live = await adapters.journeys.list(ctx, []);
    const desired = { name: "vip", status: "live", definition: snake } as Item;
    expect(plan({ journeys: [desired] }, { journeys: live })).toEqual([]);
    const written = { name: "vip", status: "live", definition: camel } as Item;
    expect(plan({ journeys: [written] }, { journeys: live })).toEqual([]);
  });

  it("a real change is planned, and publishes through /publish and /status", async () => {
    const { ctx, calls } = fake([{ id: ID, name: "vip", status: "draft", definition: camel }]);
    const live = await adapters.journeys.list(ctx, []);
    const d = {
      name: "vip",
      status: "live",
      definition: { ...snake, reentry_secs: 120 },
    } as Item;
    const [change] = plan({ journeys: [d] }, { journeys: live });
    expect(change?.op).toBe("update");
    calls.length = 0;
    await adapters.journeys.update(ctx, d, live[0] as Item);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST journeys/${ID}/publish`,
      `POST journeys/${ID}/status`,
    ]);
    expect(calls[0]?.body).toEqual({ orgId: "org-1", definition: d.definition });
    expect(calls[1]?.body).toEqual({ orgId: "org-1", status: "live" });
  });

  it("a status-only change does not republish an equal definition", async () => {
    const { ctx, calls } = fake([{ id: ID, name: "vip", status: "draft", definition: camel }]);
    const live = await adapters.journeys.list(ctx, []);
    calls.length = 0;
    await adapters.journeys.update(
      ctx,
      { name: "vip", status: "live", definition: snake } as Item,
      live[0] as Item,
    );
    expect(calls.map((c) => c.path)).toEqual([`journeys/${ID}/status`]);
  });

  it("create makes the journey, publishes, then sets the status; prune pauses through /status", async () => {
    const { ctx, calls } = fake([]);
    await adapters.journeys.create(ctx, { name: "vip", status: "live", definition: snake } as Item);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST journeys",
      `POST journeys/${ID}/publish`,
      `POST journeys/${ID}/status`,
    ]);
    calls.length = 0;
    await adapters.journeys.remove?.(ctx, { id: ID, name: "vip" } as Item);
    expect(calls).toEqual([
      { method: "POST", path: `journeys/${ID}/status`, body: { orgId: "org-1", status: "paused" } },
    ]);
  });
});
