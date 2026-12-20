import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Api, call } from "./client.ts";
import { clock, costOf, retryAfterMs } from "./pacing.ts";

/** OP-61: apply waits for the rate-limit window when the next call would not fit. */

const real = { ...clock };
let now = 0;
const slept: number[] = [];

beforeEach(() => {
  now = 1_000_000;
  slept.length = 0;
  clock.now = () => now;
  clock.sleep = async (ms) => {
    slept.push(ms);
    now += ms;
  };
});
afterEach(() => Object.assign(clock, real));

const answer = (status: number, h: Record<string, string>, body: unknown = {}) => ({
  ok: status < 400,
  status,
  json: async () => body,
  headers: { get: (k: string) => h[k.toLowerCase()] ?? null },
});

const api = (http: Api["http"]): Api => ({ base: "http://x", http });

describe("costOf", () => {
  it("a batch costs one plus each request, anything else one", () => {
    expect(costOf("batch", { requests: [1, 2, 3] })).toBe(4);
    expect(costOf("batch?org=o", { requests: new Array(50).fill(0) })).toBe(51);
    expect(costOf("flags", undefined)).toBe(1);
    expect(costOf("batch", {})).toBe(1);
  });
});

describe("retryAfterMs", () => {
  it("reads Retry-After, then RateLimit-Reset, at least a second and at most a window", () => {
    expect(retryAfterMs({ get: (k) => (k === "retry-after" ? "7" : null) })).toBe(7000);
    expect(retryAfterMs({ get: (k) => (k === "ratelimit-reset" ? "0" : null) })).toBe(1000);
    expect(retryAfterMs({ get: (k) => (k === "retry-after" ? "900" : null) })).toBe(60_000);
    expect(retryAfterMs({ get: () => null })).toBeUndefined();
    expect(retryAfterMs(undefined)).toBeUndefined();
  });
});

describe("call", () => {
  it("sleeps until the window resets when a batch does not fit, and not for one that does", async () => {
    const sent: string[] = [];
    const http: Api["http"] = async (url) => {
      sent.push(url);
      return answer(200, { "ratelimit-remaining": "5", "ratelimit-reset": "20" });
    };
    const a = api(http);
    await call(a, "GET", "flags");
    expect(slept).toEqual([]);
    await call(a, "POST", "batch", { requests: [1, 2, 3] }); // needs 4, 5 left
    expect(slept).toEqual([]);
    await call(a, "POST", "batch", { requests: new Array(10).fill(0) }); // needs 11, 5 left
    expect(slept).toEqual([20_000]);
    expect(sent).toHaveLength(3);
  });

  it("does not wait once the window has ended, or without the headers", async () => {
    let n = 0;
    const http: Api["http"] = async () =>
      n++ === 0
        ? answer(200, { "ratelimit-remaining": "0", "ratelimit-reset": "5" })
        : answer(200, {});
    const a = api(http);
    await call(a, "GET", "flags");
    now += 6000;
    await call(a, "GET", "flags");
    await call(a, "GET", "flags");
    expect(slept).toEqual([]);
  });

  it("waits out a 429 and sends the call again, twice at most", async () => {
    let n = 0;
    const http: Api["http"] = async () =>
      n++ < 2
        ? answer(429, { "retry-after": "3" }, { error: "rate_limited" })
        : answer(200, {}, { ok: 1 });
    expect(await call(api(http), "GET", "flags")).toEqual({ ok: 1 });
    expect(slept).toEqual([3000, 3000]);
    n = -5;
    await expect(call(api(http), "GET", "flags")).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
    });
  });
});
