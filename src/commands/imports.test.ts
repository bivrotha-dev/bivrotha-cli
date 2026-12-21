import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import { chunks, records } from "./imports.ts";

const PROP = "4e2d1c0b-9a8f-4e7d-b6c5-a4b3c2d1e0f9";
const ID = "0f6c1a52-3b7e-4c2d-9a41-8d5e7f90a1b2";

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

interface Call {
  method: string;
  url: string;
  body: string | undefined;
  headers: Record<string, string>;
}
/** Answers "METHOD /path" with queued responses (the last repeats); records every call. */
function fakeFetch(routes: Record<string, [number, unknown, Record<string, string>?][]>) {
  const calls: Call[] = [];
  const f = async (
    url: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body, headers: init?.headers ?? {} });
    const queue = routes[`${method} ${new URL(url).pathname}`] ?? [];
    const [status, body, h = {}] = (queue.length > 1 ? queue.shift() : queue[0]) ?? [
      404,
      { error: "not_found" },
    ];
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: status < 300,
      status,
      headers: {
        get: (k: string) =>
          k === "content-type" ? "application/json" : (h[k.toLowerCase()] ?? null),
      },
      text: async () => text,
    };
  };
  return { f: f as unknown as typeof fetch, calls };
}

const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const bv = (argv: string[], f: typeof fetch, out = io()) =>
  run([...argv, "--token", "t", "--json"], out.io, {
    env: {
      BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none",
      CI: "1",
      BIVROTHA_PROPERTY_ID: PROP,
      BIVROTHA_API_KEY: "bvk_s",
    },
    secrets: mem(),
    tty: false,
    fetch: f,
  });
const tmp = (name: string, text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "bv-imports-")), name);
  writeFileSync(p, text);
  return p;
};

describe("file splitting (EV-96)", () => {
  it("keeps a quoted newline inside its record", () => {
    expect(records('a,b\n1,"x\ny"\n2,z\n\n')).toEqual(["a,b", '1,"x\ny"', "2,z"]);
  });
  it("starts the first CSV chunk with the header and numbers data rows from 0", () => {
    const text = `h\n${Array.from({ length: 2500 }, (_, i) => `r${i}`).join("\n")}\n`;
    const c = chunks(text, "csv", 0);
    expect(c.map((x) => [x.offset, x.rows])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 500],
    ]);
    expect(c[0]?.body.startsWith("h\nr0\n")).toBe(true);
    expect(c[1]?.body.startsWith("r1000\n")).toBe(true);
  });
  it("skips the rows the run has already handled and sends no header again", () => {
    const c = chunks("h\na\nb\nc\n", "csv", 2);
    expect(c).toEqual([{ offset: 2, rows: 1, body: "c\n" }]);
    expect(chunks("a\nb\n", "ndjson", 2)).toEqual([]);
  });
  it("sends the header of a CSV without rows", () => {
    expect(chunks("h\n", "csv", 0)).toEqual([{ offset: 0, rows: 0, body: "h\n" }]);
  });
});

describe("bivrotha imports (EV-96)", () => {
  const map = tmp(
    "map.json",
    JSON.stringify({ eventName: "order", subjectColumn: "c", purposes: ["analytics"] }),
  );

  it("creates a url run with the mapping and the run-level dry run", async () => {
    const { f, calls } = fakeFetch({
      "POST /api/v1/imports": [[201, { id: ID, mode: "url", status: "queued" }]],
    });
    const out = io();
    const code = await bv(
      [
        "imports",
        "create",
        "--url",
        "https://f.example/a.csv",
        "--map",
        map,
        "--dry-run",
        "--name",
        "a",
      ],
      f,
      out,
    );
    expect(code).toBe(EXIT.OK);
    const c = calls[0] as Call;
    expect(c.url).not.toContain("dryRun=1"); // the request-level dry run would create nothing
    expect(JSON.parse(c.body ?? "{}")).toMatchObject({
      propertyId: PROP,
      url: "https://f.example/a.csv",
      format: "csv",
      label: "a",
      dryRun: true,
      mapping: { eventName: "order" },
    });
  });

  it("refuses a csv without a mapping and a call with both or neither source", async () => {
    const { f } = fakeFetch({});
    expect(await bv(["imports", "create", "--source", "https://f.example/a.csv"], f)).toBe(
      EXIT.USAGE,
    );
    expect(await bv(["imports", "create", "--format", "ndjson"], f)).toBe(EXIT.USAGE);
  });

  it("creates an upload run, sends the chunks with their offsets, waits on 429 and completes", async () => {
    const file = tmp("a.ndjson", '{"a":1}\n{"a":2}\n');
    const { f, calls } = fakeFetch({
      "POST /api/v1/imports": [[201, { id: ID, mode: "upload", status: "running" }]],
      [`GET /api/v1/imports/${ID}`]: [
        [200, { id: ID, status: "running", format: "ndjson", cursorRow: 0, propertyId: PROP }],
      ],
      ["POST /v1/imports/" + ID + "/rows"]: [
        [429, { error: "rate_limited" }, { "retry-after": "0" }],
        [
          202,
          {
            read: 2,
            accepted: 2,
            duplicate: 0,
            quarantined: 0,
            rejected: 0,
            anonymous: 0,
            skipped: 0,
            cursorRow: 2,
          },
        ],
      ],
      ["POST /v1/imports/" + ID + "/complete"]: [[200, { status: "completed" }]],
    });
    const out = io();
    expect(await bv(["imports", "create", "--file", file, "--format", "ndjson"], f, out)).toBe(
      EXIT.OK,
    );
    const rows = calls.filter((c) => c.url.includes("/rows"));
    expect(rows).toHaveLength(2); // the 429 is sent again
    expect(rows[1]?.url).toContain("?offset=0");
    expect(rows[1]?.body).toBe('{"a":1}\n{"a":2}\n');
    expect(rows[1]?.headers["x-bivrotha-secret"]).toBe("bvk_s");
    expect(calls.at(-1)?.url).toContain("/complete");
    expect(JSON.parse(out.o.join(""))).toMatchObject({
      importId: ID,
      sent: 2,
      totals: { accepted: 2 },
    });
  });

  it("keeps a progress note while a file is sent and removes it when the run completes (EV-96)", async () => {
    const file = tmp("c.ndjson", '{"a":1}\n');
    const note = `/tmp/__bv_cfg_none/imports/${ID}.json`;
    let seen = "";
    const { f } = fakeFetch({
      ["GET /api/v1/imports/" + ID]: [
        [200, { id: ID, status: "running", format: "ndjson", cursorRow: 0, propertyId: PROP }],
      ],
      ["POST /v1/imports/" + ID + "/rows"]: [[202, { read: 1, accepted: 1, cursorRow: 1 }]],
      ["POST /v1/imports/" + ID + "/complete"]: [[200, {}]],
    });
    const spy = (async (url: string, init?: Parameters<typeof fetch>[1]) => {
      // by the time the run is closed the note of the last chunk is on disk
      if (String(url).endsWith("/complete")) seen = readFileSync(note, "utf8");
      return (f as unknown as (u: string, i?: unknown) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    expect(await bv(["imports", "upload", ID, "--file", file], spy)).toBe(EXIT.OK);
    expect(JSON.parse(seen)).toMatchObject({ importId: ID, file, cursorRow: 1 });
    expect(existsSync(note)).toBe(false);
  });

  it("continues after the run's cursor and refuses a run that is not open", async () => {
    const file = tmp("b.ndjson", '{"a":1}\n{"a":2}\n{"a":3}\n');
    const open = fakeFetch({
      ["GET /api/v1/imports/" + ID]: [
        [200, { id: ID, status: "running", format: "ndjson", cursorRow: 2, propertyId: PROP }],
      ],
      ["POST /v1/imports/" + ID + "/rows"]: [[202, { read: 1, accepted: 1 }]],
      ["POST /v1/imports/" + ID + "/complete"]: [[200, {}]],
    });
    expect(await bv(["imports", "upload", ID, "--file", file], open.f)).toBe(EXIT.OK);
    const row = open.calls.find((c) => c.url.includes("/rows"));
    expect(row?.url).toContain("offset=2");
    expect(row?.body).toBe('{"a":3}\n');
    const closed = fakeFetch({
      ["GET /api/v1/imports/" + ID]: [
        [200, { id: ID, status: "failed", format: "ndjson", cursorRow: 0, propertyId: PROP }],
      ],
    });
    expect(await bv(["imports", "upload", ID, "--file", file], closed.f)).toBe(EXIT.INVALID);
  });

  it("downloads the rejected rows to a file", async () => {
    const { f } = fakeFetch({
      ["GET /api/v1/imports/" + ID + "/rejected"]: [[200, '{"row":2}\n{"row":4}\n']],
    });
    const out = join(mkdtempSync(join(tmpdir(), "bv-rej-")), "r.ndjson");
    expect(await bv(["imports", "rejected", ID, "--out", out], f)).toBe(EXIT.OK);
    expect(readFileSync(out, "utf8")).toBe('{"row":2}\n{"row":4}\n');
  });

  it("calls get, list, cancel and resume", async () => {
    const { f, calls } = fakeFetch({
      ["GET /api/v1/imports/" + ID]: [[200, { id: ID }]],
      "GET /api/v1/imports": [[200, { data: [], nextCursor: null }]],
      ["POST /api/v1/imports/" + ID + "/cancel"]: [[200, { status: "cancelled" }]],
      ["POST /api/v1/imports/" + ID + "/resume"]: [[200, { status: "queued" }]],
    });
    for (const argv of [
      ["get", ID],
      ["list", "--status", "failed"],
      ["cancel", ID],
      ["resume", ID],
    ])
      expect(await bv(["imports", ...argv], f)).toBe(EXIT.OK);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `GET /api/v1/imports/${ID}`,
      "GET /api/v1/imports",
      `POST /api/v1/imports/${ID}/cancel`,
      `POST /api/v1/imports/${ID}/resume`,
    ]);
  });
});

describe("bivrotha imports name and delete (EV-97)", () => {
  it("names a run and clears the label with an empty one", async () => {
    const { f, calls } = fakeFetch({ [`PATCH /api/v1/imports/${ID}`]: [[200, { id: ID }]] });
    expect(await bv(["imports", "name", ID, "2023 orders"], f)).toBe(EXIT.OK);
    expect(await bv(["imports", "name", ID, ""], f)).toBe(EXIT.OK);
    expect(calls.map((c) => JSON.parse(c.body ?? "{}"))).toEqual([
      { label: "2023 orders" },
      { label: null },
    ]);
  });

  it("delete counts first and says how many it deletes; --dry-run only counts", async () => {
    const { f, calls } = fakeFetch({
      [`DELETE /api/v1/imports/${ID}`]: [[200, { matched: 12, importId: ID }]],
    });
    const out = io();
    expect(await bv(["imports", "delete", ID], f, out)).toBe(EXIT.OK);
    expect(calls.map((c) => new URL(c.url).searchParams.get("dryRun"))).toEqual(["1", null]);
    expect(out.e.join("")).toContain("12 events match");
    calls.length = 0;
    expect(await bv(["imports", "delete", ID, "--dry-run"], f)).toBe(EXIT.OK);
    expect(calls.map((c) => new URL(c.url).searchParams.get("dryRun"))).toEqual(["1"]);
  });

  it("events delete takes --import-id alone", async () => {
    const { f, calls } = fakeFetch({ "DELETE /api/v1/events": [[200, { matched: 3 }]] });
    expect(await bv(["events", "delete", "--import-id", ID, "--dry-run"], f)).toBe(EXIT.OK);
    expect(new URL((calls[0] as Call).url).searchParams.get("importId")).toBe(ID);
  });
});
