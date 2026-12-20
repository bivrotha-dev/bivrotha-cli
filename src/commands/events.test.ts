import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, parseArgs } from "../args.ts";
import { run } from "../cli.ts";
import {
  chunk,
  deleteQuery,
  dryRunSummary,
  fateRow,
  gmvQuery,
  idsFromFile,
  listQuery,
  refundBody,
  revenueQuery,
  schemaSettingsBody,
  seqOf,
  sinceTime,
  toEnvelope,
  violationsQuery,
} from "./events.ts";

describe("events violations query (EV-62)", () => {
  it("maps flags to GET /schemas/violations and takes the property from the profile", () => {
    const group = "--group-by event,path,rule,source,sdkVersion";
    const range = "--from 2026-12-19T10:00:00Z --to 2026-12-19T11:00:00Z";
    const filters = "--event purchase --source shop-ios --rule type:money";
    const more = "--outcome rejected --limit 20";
    const flags = [group, range, filters, more].join(" ").split(" ");
    const a = parseArgs(["events", "violations", ...flags]);
    expect(violationsQuery(a, "p1")).toEqual({
      propertyId: "p1",
      groupBy: "event,path,rule,source,sdkVersion",
      from: "2026-12-19T10:00:00Z",
      to: "2026-12-19T11:00:00Z",
      event: "purchase",
      rule: "type:money",
      source: "shop-ios",
      outcome: "rejected",
      limit: "20",
    });
    expect(violationsQuery(parseArgs(["events", "violations", "--property", "p2"]), "p1")).toEqual({
      propertyId: "p2",
    });
    expect(violationsQuery(parseArgs(["events", "violations"]))).toEqual({});
  });
});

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
    // EV-72: delete everything one source sent in a window
    const bySource = parseArgs([
      "events",
      "delete",
      "--source",
      "seller-server",
      "--from",
      "a",
      "--to",
      "b",
    ]);
    expect(deleteQuery(bySource)).toEqual({ source: "seller-server", from: "a", to: "b" });
    // CS-73: a delete by range carries the count of a dry run
    const confirmed = parseArgs(["events", "delete", "--from", "a", "--to", "b", "--confirm=42"]);
    expect(deleteQuery(confirmed)).toEqual({ from: "a", to: "b", confirm: "42" });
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
  it("takes --by for a per-seller report (EV-50)", () => {
    const a = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--by", "owner"]);
    expect(revenueQuery(a)).toEqual({ from: "f", to: "t", by: "owner" });
  });
});

describe("events gmv and channel (MK-64, MK-74)", () => {
  it("passes the channel and the per-channel split to revenue", () => {
    const a = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--channel", "own-shop"]);
    expect(revenueQuery(a)).toEqual({ from: "f", to: "t", channel: "own-shop" });
    const g = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--group-by", "channel"]);
    expect(revenueQuery(g)).toEqual({ from: "f", to: "t", groupBy: "channel" });
  });
  it("needs a window and passes the seller, group and channel to gmv", () => {
    const a = parseArgs([
      "events",
      "gmv",
      "--from",
      "f",
      "--to",
      "t",
      "--subject",
      "e:1",
      "--group",
      "store-1",
      "--channel",
      "market-b",
    ]);
    expect(gmvQuery(a, "p1")).toEqual({
      from: "f",
      to: "t",
      subject: "e:1",
      propertyId: "p1",
      groupId: "store-1",
      channel: "market-b",
    });
    expect(() => gmvQuery(parseArgs(["events", "gmv", "--from", "f"]))).toThrow();
  });
});

describe("events revenue streams (EV-51)", () => {
  it("passes --stream and takes --by stream", () => {
    const one = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--stream", "gmv"]);
    expect(revenueQuery(one)).toEqual({ from: "f", to: "t", stream: "gmv" });
    const all = parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--by", "stream"]);
    expect(revenueQuery(all)).toEqual({ from: "f", to: "t", by: "stream" });
  });
});

describe("events revenue period and kinds (EV-106)", () => {
  it("passes --refunds-by and --kind", () => {
    const a = parseArgs([
      "events",
      "revenue",
      "--from",
      "f",
      "--to",
      "t",
      "--refunds-by",
      "refund",
      "--kind",
      "return,chargeback",
    ]);
    expect(revenueQuery(a)).toEqual({
      from: "f",
      to: "t",
      refundsBy: "refund",
      kind: "return,chargeback",
    });
    expect(() =>
      revenueQuery(
        parseArgs(["events", "revenue", "--from", "f", "--to", "t", "--refunds-by", "x"]),
      ),
    ).toThrow();
  });
});

describe("events refund body (EV-105, EV-106)", () => {
  it("names the purchase by event id or by --order-id, never both or neither", () => {
    expect(refundBody(parseArgs(["events", "refund", "e1"]))).toEqual({
      eventId: "e1",
      reason: "",
    });
    expect(
      refundBody(parseArgs(["events", "refund", "--order-id", "o1", "--refund-id", "r-1"]), "p1"),
    ).toEqual({
      orderId: "o1",
      propertyId: "p1",
      refundId: "r-1",
      reason: "",
    });
    expect(refundBody(parseArgs(["events", "refund", "e1", "--method", "store_credit"]))).toEqual({
      eventId: "e1",
      method: "store_credit",
      reason: "",
    });
    expect(() => refundBody(parseArgs(["events", "refund", "e1", "--method", "cheque"]))).toThrow();
    expect(() => refundBody(parseArgs(["events", "refund"]))).toThrow();
    expect(() => refundBody(parseArgs(["events", "refund", "e1", "--order-id", "o1"]))).toThrow();
  });
  it("carries kind, date, currency and lines", () => {
    const a = parseArgs([
      "events",
      "refund",
      "--order-id",
      "o1",
      "--kind",
      "return",
      "--occurred-at",
      "2026-12-10T00:00:00Z",
      "--currency",
      "eur",
      "--item",
      "sku-1:2:4.50",
      "--item",
      "sku-2",
    ]);
    expect(refundBody(a)).toEqual({
      orderId: "o1",
      kind: "return",
      occurredAt: "2026-12-10T00:00:00Z",
      currency: "EUR",
      items: [{ item_id: "sku-1", quantity: 2, amount: "4.50" }, { item_id: "sku-2" }],
      reason: "",
    });
    expect(() =>
      refundBody(parseArgs(["events", "refund", "--order-id", "o", "--kind", "gift"])),
    ).toThrow();
    expect(() =>
      refundBody(parseArgs(["events", "refund", "--order-id", "o", "--item", "a:x"])),
    ).toThrow();
  });
});

describe("events list and get (EV-31, EV-34)", () => {
  it("maps list flags to the GET /v1/events query; --all asks for the largest page", () => {
    const flags =
      "--status quarantined --name purchase --reason schema: --source shop-web --trace-id 4bf92f3577b34da6a3ce929d0e0e4736";
    const range = "--from 2026-12-19T10:00:00Z --to 2026-12-19T11:00:00Z --limit 5";
    const a = parseArgs(["events", "list", ...flags.split(" "), ...range.split(" ")]);
    expect(listQuery(a)).toEqual({
      status: "quarantined",
      eventName: "purchase",
      reason: "schema:",
      source: "shop-web",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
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
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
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
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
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

describe("events send --group", () => {
  it("--group takes its value, and the short form carries it as the envelope's groupId", () => {
    const a = parseArgs(["events", "send", "item_viewed", "--group", "store-a"]);
    expect(a.pos).toEqual(["events", "send", "item_viewed"]);
    expect(toEnvelope({ name: "item_viewed", groupId: "store-a" })).toMatchObject({
      eventName: "item_viewed",
      groupId: "store-a",
    });
    expect(toEnvelope({ name: "item_viewed" })).not.toHaveProperty("groupId");
  });
});

describe("events schema-settings set (CS-59)", () => {
  it("turns --item-field flags into subjectMatter, over a --data body", () => {
    const a = parseArgs([
      "events",
      "schema-settings",
      "set",
      "--data",
      '{"eventName":"x","subjectMatter":{"brand":"item"}}',
      "--event",
      "listing_view",
      "--item-field",
      "title",
      "--item-field",
      "items.category",
    ]);
    expect(schemaSettingsBody(a)).toEqual({
      eventName: "listing_view",
      subjectMatter: { brand: "item", title: "item", "items.category": "item" },
    });
  });
  it("--aspects sets the event's mapping mode and inherit clears it", () => {
    const set = (m: string) =>
      schemaSettingsBody(
        parseArgs([
          "events",
          "schema-settings",
          "set",
          "--data",
          '{"eventName":"x"}',
          "--aspects",
          m,
        ]),
      );
    expect(set("explicit")).toEqual({ eventName: "x", aspects: "explicit" });
    expect(set("inherit")).toEqual({ eventName: "x", aspects: null });
    expect(() => set("some")).toThrow();
  });
  it("leaves the body alone without the flags", () => {
    const a = parseArgs(["events", "schema-settings", "set", "--data", '{"eventName":"x"}']);
    expect(schemaSettingsBody(a)).toEqual({ eventName: "x" });
  });
});

describe("events send --dry-run summary (EV-24)", () => {
  it("says what consent, identity and destinations would do, in three lines", () => {
    const lines = dryRunSummary({
      engineConsent: {
        decision: "partial",
        reason: "allowed",
        purposesKept: ["analytics"],
        purposesDropped: [{ purpose: "advertising", reason: "not_granted" }],
      },
      identity: {
        profileId: "p1",
        wouldCreate: false,
        wouldLink: [{}],
        wouldMerge: [{ eventsMoved: 3 }],
      },
      destinations: [
        { name: "warehouse", wouldSend: true },
        { name: "ads", wouldSend: false, reason: "no advertising consent" },
      ],
    });
    expect(lines).toEqual([
      "consent: partial (allowed); kept analytics; dropped advertising (not_granted)",
      "identity: would land on profile p1, link 1 key(s), merge 1 profile(s), 3 event(s) move",
      "destinations: warehouse, ads (held back: no advertising consent)",
    ]);
  });

  it("explains a drop, a skipped identity and a public key", () => {
    expect(
      dryRunSummary({
        engineConsent: { decision: "drop", reason: "no_consent_signal" },
        identity: { skipped: "consent_drop" },
      }),
    ).toEqual([
      "consent: drop (no_consent_signal); kept none",
      "identity: skipped (consent_drop)",
      "destinations: none",
    ]);
    expect(dryRunSummary({ engineConsent: { decision: "allow", reason: "allowed" } })[1]).toBe(
      "identity: not shown (needs a server key)",
    );
    expect(dryRunSummary(undefined)[0]).toBe("consent: not reported by this edge");
  });

  it("prints the summary to stderr and the receipt to stdout", async () => {
    const body = {
      events: [{ status: "valid", engineConsent: { decision: "allow", reason: "allowed" } }],
    };
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 202,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
        json: async () => body,
      };
    }) as unknown as typeof fetch;
    const o: string[] = [];
    const e: string[] = [];
    const deps = {
      env: {
        BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
        CI: "1",
        BIVROTHA_PROPERTY_ID: "p1",
        BIVROTHA_API_KEY: "bvk_x",
      },
      secrets: { kind: "memory" as const, get: () => undefined, set: () => {}, delete: () => {} },
      tty: false,
      fetch: f,
    };
    const io = { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) };
    expect(await run(["events", "send", "page_view", "--dry-run", "--json"], io, deps)).toBe(0);
    expect(urls[0]).toContain("dryRun=1");
    expect(e.join("")).toContain("consent: allow (allowed); kept none");
    expect(JSON.parse(o.join("")).events[0].status).toBe("valid");
  });
});

describe("events send --seq (EV-26)", () => {
  it("carries the sender's sequence number into the envelope; nothing sets it by default", () => {
    expect(toEnvelope({ name: "traits", seq: "7" })).toMatchObject({ seq: 7 });
    expect(toEnvelope({ name: "traits", seq: 3 })).toMatchObject({ seq: 3 });
    expect(toEnvelope({ name: "traits", seq: "9007199254740993" })).toMatchObject({
      seq: "9007199254740993",
    });
    expect(toEnvelope({ name: "traits" })).not.toHaveProperty("seq");
  });
  it("refuses a negative, fractional or non-numeric seq", () => {
    for (const bad of ["-1", "1.5", "abc", "", true]) expect(() => seqOf(bad)).toThrow(/seq/);
    expect(seqOf(undefined)).toBeUndefined();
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

describe("events explain and record (DX-95, DX-96)", () => {
  const calls: string[] = [];
  const reply = (url: string) => {
    calls.push(url);
    const path = new URL(url).pathname;
    const body =
      path === "/api/v1/debug/explain"
        ? {
            eventId: "e1",
            verdict: "dropped",
            stage: "consent",
            outcome: "dropped",
            reason: "opt_in_no_consent",
            message: "The subject has not consented.",
            fix: { cli: "bivrotha consent set <subject> --grant analytics", docs: "d" },
            stages: [{ stage: "consent", outcome: "dropped", at: "2026-12-19T10:00:00Z" }],
            traceUrl: "https://app.test/developers/debugger?event=e1",
          }
        : { version: 1, recordedAt: "now", subject: "subject_1", events: [{}, {}] };
    return {
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
      text: async () => JSON.stringify(body),
    };
  };
  const bv = async (argv: string[]) => {
    const out: string[] = [];
    const code = await run(
      [...argv, "--token", "t", "--org", "o1"],
      {
        out: (s: string) => void out.push(s),
        err: () => undefined,
      },
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        tty: false,
        fetch: reply as unknown as typeof fetch,
      },
    );
    return { code, out: out.join("") };
  };

  it("explain prints the stage, the reason and the next step", async () => {
    const r = await bv(["events", "explain", "e1"]);
    expect(r.code).toBe(EXIT.OK);
    expect(calls.at(-1)).toContain("eventId=e1");
    expect(r.out).toContain("e1: dropped");
    expect(r.out).toContain("reason: opt_in_no_consent");
    expect(r.out).toContain("next: bivrotha consent set <subject> --grant analytics");
    expect((await bv(["events", "explain"])).code).toBe(EXIT.USAGE);
  });

  it("record writes the scrubbed fixture, and --no-scrub asks for the real one", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "bv-rec-")), "f.json");
    const r = await bv(["events", "record", "--subject", "u1", "--property", "p1", "--out", out]);
    expect(r.code).toBe(EXIT.OK);
    expect(calls.at(-1)).toContain("subject=u1");
    expect(calls.at(-1)).not.toContain("scrub=0");
    const saved = JSON.parse(readFileSync(out, "utf8"));
    expect(saved).toMatchObject({ version: 1, subject: "subject_1" });
    const raw = ["events", "record", "--subject", "u1", "--property", "p1", "--out", out];
    await bv([...raw, "--no-scrub"]);
    expect(calls.at(-1)).toContain("scrub=0");
    expect((await bv(["events", "record", "--subject", "u1"])).code).toBe(EXIT.USAGE);
  });

  it("reads --since as a duration or a time", () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(sinceTime("7d", now)).toBe("2026-12-12T12:00:00.000Z");
    expect(sinceTime("90m", now)).toBe("2026-12-19T10:30:00.000Z");
    expect(sinceTime("2026-12-01", now)).toBe("2026-12-01T00:00:00.000Z");
    expect(() => sinceTime("soon", now)).toThrow(/since/);
  });
});
