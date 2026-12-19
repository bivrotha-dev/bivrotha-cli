import { describe, expect, it } from "vitest";
import { parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import { chunk, deleteQuery, fateRow, idsFromFile, listQuery, revenueQuery } from "./events.ts";

describe("events delete query", () => {
  it("maps flags to the DELETE /events selector", () => {
    const a = parseArgs(["events", "delete", "--subject", "u1", "--name", "buy", "--dry-run"]);
    expect(deleteQuery(a, "p1")).toEqual({
      subject: "u1",
      eventName: "buy",
      propertyId: "p1",
      dryRun: "1",
    });
    expect(deleteQuery(parseArgs(["events", "delete"]))).toEqual({});
  });
});

describe("events revenue query", () => {
  it("needs a window and passes subject and property", () => {
    const a = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--subject", "e:1"]);
    expect(revenueQuery(a, "p1")).toEqual({
      from: "f",
      to: "t",
      subject: "e:1",
      propertyId: "p1",
    });
    expect(() => revenueQuery(parseArgs(["events", "revenue", "--from", "f"]))).toThrow();
  });
});

describe("events list and get (EV-31, EV-34)", () => {
  it("maps list flags to the GET /v1/events query; --all asks for the largest page", () => {
    const flags = "--status quarantined --name purchase --reason schema: --source shop-web";
    const range = "--from 2026-12-19T10:00:00Z --to 2026-12-19T11:00:00Z --limit 5";
    const a = parseArgs(["events", "list", ...flags.split(" "), ...range.split(" ")]);
    expect(listQuery(a)).toEqual({
      status: "quarantined",
      eventName: "purchase",
      reason: "schema:",
      source: "shop-web",
      from: "2026-12-19T10:00:00Z",
      to: "2026-12-19T11:00:00Z",
      limit: "5",
    });
    expect(listQuery(parseArgs(["events", "list", "--all"]))).toEqual({ limit: "500" });
  });

  it("reads ids from a file and cuts them into chunks of 1000", () => {
    expect(idsFromFile("a\n\n# note\nb # trailing\r\n  c  \n")).toEqual(["a", "b", "c"]);
    const ids = Array.from({ length: 2500 }, (_, i) => String(i));
    expect(chunk(ids).map((c) => c.length)).toEqual([1000, 1000, 500]);
    expect(chunk([])).toEqual([]);
  });

  it("fateRow shows source, lane, kept and dropped purposes, warnings and the three timestamps", () => {
    const r = fateRow({
      id: "e1",
      status: "stored",
      source: "shop-web",
      lane: "live",
      purposes: {
        claimed: ["analytics", "advertising"],
        kept: ["analytics"],
        dropped: ["advertising"],
      },
      warnings: [{ path: "attributes.x", rule: "undeclared" }],
      receivedAt: "r",
      processedAt: "p",
      storedAt: "s",
    });
    expect(r).toMatchObject({
      source: "shop-web",
      lane: "live",
      kept: "analytics",
      dropped: "advertising",
      warnings: "attributes.x:undeclared",
      receivedAt: "r",
      processedAt: "p",
      storedAt: "s",
    });
  });
});

describe("events list and get against a fake edge", () => {
  const deps = (f: typeof fetch) => ({
    env: {
      BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
      CI: "1",
      BIVROTHA_PROPERTY_ID: "p1",
      BIVROTHA_API_KEY: "bvk_x",
    },
    secrets: {
      kind: "memory" as const,
      get: () => undefined,
      set: () => {},
      delete: () => {},
    },
    tty: false,
    fetch: f,
  });
  const io = () => {
    const o: string[] = [];
    const e: string[] = [];
    return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
  };
  const reply = (body: unknown) =>
    ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(body),
      json: async () => body,
    }) as unknown;

  it("--all follows nextCursor and --ndjson prints one fate per line", async () => {
    const pages = [
      { events: [{ id: "a", status: "stored" }], nextCursor: "c2" },
      { events: [{ id: "b", status: "stored" }], nextCursor: null },
    ];
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return reply(pages.shift());
    }) as unknown as typeof fetch;
    const out = io();
    expect(await run(["events", "list", "--all", "--ndjson"], out.io, deps(f))).toBe(0);
    const lines = out.o.join("").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).id)).toEqual(["a", "b"]);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/v1/events?limit=500");
    expect(urls[1]).toContain("cursor=c2");
  });

  it("get with several ids or --file uses the bulk route", async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const f = (async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({
        url,
        ...(init?.method ? { method: init.method } : {}),
        ...(init?.body ? { body: init.body } : {}),
      });
      return reply({ events: [{ id: "a", status: "stored" }], unknown: ["b"], clientIds: {} });
    }) as unknown as typeof fetch;
    const out = io();
    expect(await run(["events", "get", "a", "b", "--json"], out.io, deps(f))).toBe(0);
    expect(calls[0]?.url).toContain("/v1/events/fates");
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ ids: ["a", "b"] });
    expect(JSON.parse(out.o.join("")).unknown).toEqual(["b"]);
  });
});

describe("events send --wait and batch files (EV-19, EV-20)", () => {
  it("maps --wait and --timeout-ms to the query; --timeout-ms alone is a usage error", async () => {
    const { sendQuery } = await import("./events.ts");
    expect(sendQuery(parseArgs(["events", "send", "x"]))).toEqual({});
    expect(sendQuery(parseArgs(["events", "send", "x", "--dry-run"]))).toEqual({ dryRun: 1 });
    const waited = parseArgs(["events", "send", "x", "--wait", "--timeout-ms", "3000"]);
    expect(sendQuery(waited)).toEqual({ wait: "processed", timeoutMs: "3000" });
    expect(() => sendQuery(parseArgs(["events", "send", "x", "--timeout-ms", "3000"]))).toThrow();
  });

  it("reads defaults from a JSON batch or an NDJSON first line and passes them through", async () => {
    const { parseBatchFile } = await import("./events.ts");
    const defaults = { subject: { accountId: "u1" }, purposes: ["analytics"] };
    const events = [{ eventName: "a" }, { eventName: "b" }];
    expect(parseBatchFile(JSON.stringify({ events, defaults }, null, 2))).toEqual({
      events,
      defaults,
    });
    const nd = `${JSON.stringify({ defaults })}\n{"eventName":"a"}\n`;
    expect(parseBatchFile(nd)).toEqual({ events: [{ eventName: "a" }], defaults });
    expect(parseBatchFile('[{"eventName":"a"}]')).toEqual({ events: [{ eventName: "a" }] });
    expect(parseBatchFile('{"events":[{"eventName":"a"}]}')).toEqual({
      events: [{ eventName: "a" }],
    });
  });
});
