import { describe, expect, it } from "vitest";
import { CliError } from "../args.ts";
import type { Ctx } from "../ctx.ts";
import { client } from "../http.ts";
import {
  eventsBucket,
  IMPORT_RETRIES,
  importPacer,
  retryAfterSeconds,
  statusRow,
  waitFor,
} from "./events-import-status.ts";

const ctx: Ctx = {
  profileName: "default",
  profile: {},
  apiUrl: "https://app",
  edgeUrl: "https://edge",
  property: "p1",
  apiKey: "bvk_secret",
  warnings: [],
};

const POLICY = "500;w=1;burst=5000;scope=import_events";

function fake(
  answers: { status: number; headers?: Record<string, string> | undefined; body?: unknown }[],
) {
  const seen: { url: string; body: string; headers: Record<string, string> }[] = [];
  const f: typeof fetch = async (u, init) => {
    seen.push({
      url: String(u),
      body: String(init?.body),
      headers: init?.headers as Record<string, string>,
    });
    const a = answers.shift() ?? { status: 202, body: { accepted: 0 } };
    return new Response(JSON.stringify(a.body ?? {}), {
      status: a.status,
      ...(a.headers ? { headers: a.headers } : {}),
    });
  };
  return { f, seen };
}

describe("events import --backfill pacing (EV-99)", () => {
  it("waits out a 429 and sends the same chunk again", async () => {
    const { f, seen } = fake([
      { status: 429, headers: { "retry-after": "2" }, body: { error: "rate_limited" } },
      { status: 202, body: { accepted: 2 } },
    ]);
    const sleeps: number[] = [];
    const send = importPacer(client(ctx, f), { sleep: async (ms) => void sleeps.push(ms) });
    expect(await send({ effects: "all" }, { events: [{}, {}] })).toEqual({ accepted: 2 });
    expect(sleeps).toEqual([2000]);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.body).toBe(seen[0]?.body);
    expect(seen[0]?.url).toBe("https://edge/v1/import?effects=all");
    expect(seen[0]?.headers["x-bivrotha-secret"]).toBe("bvk_secret");
  });

  it("gives up after the retries and fails with the edge's words", async () => {
    const { f, seen } = fake(
      Array.from({ length: 20 }, () => ({
        status: 429,
        headers: { "retry-after": "30" },
        body: { error: "rate_limited", message: "too many imported events wait", retryAfter: 30 },
      })),
    );
    const send = importPacer(client(ctx, f), { sleep: async () => {} });
    const err = await send({}, { events: [{}] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).message).toMatch(/HTTP 429.*too many imported events/);
    expect(seen).toHaveLength(IMPORT_RETRIES + 1);
  });

  it("does not resend a request the edge refused for another reason", async () => {
    const { f, seen } = fake([{ status: 400, body: { error: "bad_batch", message: "no" } }]);
    const send = importPacer(client(ctx, f), { sleep: async () => {} });
    await expect(send({}, { events: [{}] })).rejects.toThrow(/HTTP 400/);
    expect(seen).toHaveLength(1);
  });

  it("waits until the events bucket holds the next chunk", async () => {
    const events = (n: number) => Array.from({ length: n }, () => ({}));
    const { f } = fake([
      {
        status: 202,
        headers: {
          "ratelimit-limit": "500",
          "ratelimit-remaining": "200",
          "ratelimit-policy": POLICY,
        },
        body: { accepted: 1000 },
      },
      { status: 202, body: { accepted: 1000 } },
    ]);
    const sleeps: number[] = [];
    const send = importPacer(client(ctx, f), { sleep: async (ms) => void sleeps.push(ms) });
    await send({}, { events: events(1000) });
    await send({}, { events: events(1000) });
    expect(sleeps).toEqual([2000]);
  });

  it("needs a property and a secret like every edge call", async () => {
    const send = importPacer(client({ ...ctx, apiKey: undefined }, fake([]).f));
    await expect(send({}, { events: [{}] })).rejects.toThrow(/BIVROTHA_API_KEY/);
  });
});

describe("import pacing helpers", () => {
  it("reads only the events bucket", () => {
    const h = (policy: string) =>
      new Headers({
        "ratelimit-limit": "500",
        "ratelimit-remaining": "7",
        "ratelimit-policy": policy,
      });
    expect(eventsBucket(h(POLICY))).toEqual({ remaining: 7, rate: 500 });
    expect(eventsBucket(h('200;w=5;name="import_property"'))).toBeUndefined();
    expect(eventsBucket(new Headers())).toBeUndefined();
  });

  it("computes the wait to the next chunk", () => {
    expect(waitFor({ remaining: 200, rate: 500 }, 1000)).toBe(2);
    expect(waitFor({ remaining: 1000, rate: 500 }, 1000)).toBe(0);
    expect(waitFor(undefined, 1000)).toBe(0);
  });

  it("reads Retry-After from the header, then the body, else 1", () => {
    expect(retryAfterSeconds(new Headers({ "retry-after": "30" }), "")).toBe(30);
    expect(retryAfterSeconds(new Headers(), '{"retryAfter":3}')).toBe(3);
    expect(retryAfterSeconds(new Headers(), "")).toBe(1);
  });
});

describe("events import-status (EV-Q3)", () => {
  it("shows the estimate in words", () => {
    expect(
      statusRow({
        queued: 1200,
        oldestQueuedAt: "2026-12-19T09:58:30Z",
        processedLastMinute: 600,
        estimatedSecondsToDrain: 120,
      }),
    ).toEqual({
      queued: 1200,
      oldest: "2026-12-19T09:58:30Z",
      processedLastMinute: 600,
      drainsIn: "120s",
    });
    expect(
      statusRow({
        queued: 5,
        oldestQueuedAt: null,
        processedLastMinute: 0,
        estimatedSecondsToDrain: null,
      }),
    ).toMatchObject({ oldest: "-", drainsIn: "unknown" });
  });
});
