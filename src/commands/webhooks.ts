import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { explicitMode, type Mode, streamLine } from "../output.ts";
import type { Env } from "./env.ts";
import { parseSse } from "./events.ts";

/** Same scheme as network/internal/webhook: "t=<unix>,v1=<hex hmac-sha256(secret, t + "." + body)>". */
export function sign(secret: string, body: string, unix: number): string {
  return `t=${unix},v1=${createHmac("sha256", secret).update(`${unix}.${body}`).digest("hex")}`;
}

export function verify(
  secret: string,
  header: string,
  body: string,
  nowUnix: number,
  toleranceS = 300,
): { ok: boolean; reason?: string } {
  let t = "";
  const v1: string[] = [];
  for (const p of header.split(",")) {
    const [k, ...rest] = p.trim().split("=");
    const val = rest.join("=");
    if (k === "t") t = val;
    if (k === "v1") v1.push(val);
  }
  const ts = Number(t);
  if (!t || !Number.isInteger(ts) || !v1.length)
    return { ok: false, reason: "malformed signature header" };
  if (Math.abs(nowUnix - ts) > toleranceS)
    return { ok: false, reason: `timestamp outside ${toleranceS}s tolerance` };
  const want = new TextEncoder().encode(sign(secret, body, ts).split("v1=")[1] ?? "");
  // Several v1 entries are allowed during secret rotation.
  const hit = v1.some((v) => {
    const got = new TextEncoder().encode(v);
    return got.length === want.length && timingSafeEqual(got, want);
  });
  return hit ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

const now = () => Math.floor(Date.now() / 1000);
const secretOf = (e: Env) => str(e.args, "--secret") ?? e.env.BIVROTHA_WEBHOOK_SECRET;

export async function webhooks(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 1, USAGE);
  const secret = secretOf(e);
  if (sub === "event-types") {
    const items = await eventTypes(e);
    // the table shows what fits a line; --output json|yaml carries schemas and samples too
    const mode = explicitMode(a);
    if (mode && mode !== "table") return items;
    const old = (t: EventType) => (t.deprecated ? ` (deprecated: use ${t.successor})` : "");
    return items.map((t) => ({
      type: t.type,
      family: t.family,
      since: t.since,
      summary: `${t.summary}${old(t)}`,
    }));
  }
  if (sub === "events") {
    // the management events a subscription can name (AJ-76); --output json|yaml adds the descriptions
    const r = (await client(e.ctx(), e.fetch).mgmt("GET", "webhooks/events")) as {
      items?: MgmtEvent[];
    };
    const items = r.items ?? [];
    const mode = explicitMode(a);
    if (mode && mode !== "table") return items;
    return items.map((t) => ({
      type: t.type,
      automatic: t.automatic ? "yes" : "",
      detail: t.detail.join(", "),
      summary: t.summary,
    }));
  }
  if (sub === "sample") {
    const type = need(a, 2, "bivrotha webhooks sample <type> [--secret s]");
    const items = await eventTypes(e);
    const hit = items.find((t) => t.type === type);
    if (!hit)
      throw new CliError(
        `unknown webhook event type ${type}: run \`bivrotha webhooks event-types\``,
        EXIT.NOT_FOUND,
      );
    return sampleRequest(hit, secret ?? SAMPLE_SECRET, now());
  }
  if (sub === "delivery") {
    const use = "bivrotha webhooks delivery <webhookId> <deliveryId>";
    const id = need(a, 2, use);
    const deliveryId = need(a, 3, use);
    return client(e.ctx(), e.fetch).mgmt(
      "GET",
      `webhooks/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(deliveryId)}`,
    );
  }
  if (sub === "redeliver") {
    const use =
      "bivrotha webhooks redeliver <webhookId> (<deliveryId> | --since <time> [--until <time>] [--status dead|held|done])";
    const id = need(a, 2, use);
    const deliveryId = a.pos[3];
    const since = str(a, "--since");
    if (!deliveryId === !since) throw usage(use);
    if (since) {
      // the replay after an outage: up to 1000 deliveries of a status, as new deliveries
      const until = str(a, "--until");
      const status = str(a, "--status");
      return client(e.ctx(), e.fetch).mgmt(
        "POST",
        `webhooks/${encodeURIComponent(id)}/deliveries/redeliver`,
        { body: { since, ...(until && { until }), ...(status && { status }) } },
      );
    }
    return client(e.ctx(), e.fetch).mgmt(
      "POST",
      `webhooks/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(String(deliveryId))}/redeliver`,
    );
  }
  if (sub === "rotate" || sub === "rotate-secret") {
    const use = "bivrotha webhooks rotate <webhookId> [--overlap-hours <0-168>]";
    const id = need(a, 2, use);
    const overlap = str(a, "--overlap-hours");
    const hours = overlap === undefined ? undefined : Number(overlap);
    if (hours !== undefined && !(Number.isInteger(hours) && hours >= 0 && hours <= 168))
      throw usage(use);
    // The new bvwhsec_ secret is printed once. `rotate` keeps the old one signing for the overlap
    // (default 24 hours); `rotate-secret` without --overlap-hours replaces it at once.
    if (sub === "rotate-secret" && hours === undefined)
      return client(e.ctx(), e.fetch).mgmt(
        "POST",
        `webhooks/${encodeURIComponent(id)}/secret/rotate`,
      );
    return client(e.ctx(), e.fetch).mgmt("POST", `webhooks/${encodeURIComponent(id)}/rotate`, {
      body: hours === undefined ? {} : { overlapHours: hours },
    });
  }
  if (sub === "replay") {
    const use =
      "bivrotha webhooks replay <webhookId> (--since <time> [--until <time>] [--types a,b.*] [--status dead|failed|all] | --after-seq <n> [--limit <n>])";
    const id = need(a, 2, use);
    const since = str(a, "--since");
    const afterSeq = str(a, "--after-seq");
    if (!since === !afterSeq) throw usage(use);
    if (afterSeq) {
      const limit = str(a, "--limit");
      return client(e.ctx(), e.fetch).mgmt("POST", `webhooks/${encodeURIComponent(id)}/replay`, {
        body: { afterSeq: Number(afterSeq), ...(limit && { limit: Number(limit) }) },
      });
    }
    const until = str(a, "--until");
    const types = str(a, "--types");
    const status = str(a, "--status");
    return client(e.ctx(), e.fetch).mgmt("POST", `webhooks/${encodeURIComponent(id)}/replay`, {
      body: {
        since,
        ...(until && { until }),
        ...(types && { types: types.split(",").map((t) => t.trim()) }),
        ...(status && { status }),
      },
    });
  }
  if (sub === "verify") {
    const header = str(a, "--signature");
    const file = str(a, "--file");
    if (!secret || !header || !file)
      throw usage("bivrotha webhooks verify --secret s --signature 't=..,v1=..' --file body.json");
    const r = verify(
      secret,
      header,
      readFileSync(file, "utf8"),
      now(),
      Number(str(a, "--tolerance") ?? 300),
    );
    if (!r.ok) throw new CliError(`invalid: ${r.reason}`, EXIT.INVALID);
    return { valid: true };
  }
  if (sub === "sign") {
    const file = str(a, "--file");
    if (!secret || !file) throw usage("bivrotha webhooks sign --secret s --file body.json");
    return { "X-Bivrotha-Signature": sign(secret, readFileSync(file, "utf8"), now()) };
  }
  if (sub === "trigger") {
    // Send a signed sample delivery to a local endpoint, to test a receiver end to end.
    const url = need(
      a,
      2,
      "bivrotha webhooks trigger <url> --secret s [--event name] [--data '{...}']",
    );
    if (!secret) throw usage("--secret (or BIVROTHA_WEBHOOK_SECRET) is required");
    const event = str(a, "--event") ?? "destination.delivery";
    const body =
      str(a, "--data") ??
      JSON.stringify({
        type: event,
        id: `evt_test_${now()}`,
        createdAt: new Date().toISOString(),
        data: { test: true },
      });
    const r = await e.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Bivrotha-Webhooks/1",
        "x-bivrotha-event": event,
        "x-bivrotha-delivery": `cli-${now()}`,
        "x-bivrotha-signature": sign(secret, body, now()),
      },
      body,
    });
    return { status: r.status, ok: r.ok };
  }
  if (sub === "listen") return listen(e, secret);
  if (sub === "relay") return relayCmd(e);
  throw usage(USAGE);
}

const SUBCOMMANDS = [
  "listen",
  "verify",
  "sign",
  "trigger",
  "relay",
  "event-types",
  "events",
  "sample",
  "delivery",
  "redeliver",
  "rotate",
  "rotate-secret",
  "replay",
];
const USAGE = `bivrotha webhooks ${SUBCOMMANDS.join("|")}`;

/** The secret `webhooks sample` signs with when none is given; printed with the sample. */
export const SAMPLE_SECRET = "whsec_sample";

interface MgmtEvent {
  type: string;
  summary: string;
  detail: string[];
  automatic: boolean;
}

interface EventType {
  type: string;
  family: string;
  summary: string;
  since: string;
  deprecated: boolean;
  successor?: string;
  example: unknown;
}

/** GET /webhooks/event-types: every type the platform sends, from the one catalog. */
async function eventTypes(e: Env): Promise<EventType[]> {
  const r = (await client(e.ctx(), e.fetch).mgmt("GET", "webhooks/event-types")) as {
    items?: EventType[];
  };
  return r.items ?? [];
}

/**
 * A sample delivery of one type as a receiver gets it: headers, signature over the exact body,
 * and the body. Management events carry their id as the delivery id.
 */
export function sampleRequest(
  t: Pick<EventType, "type" | "family" | "example">,
  secret: string,
  unix: number,
): { secret: string; headers: Record<string, string>; body: string } {
  const body = JSON.stringify(t.example);
  const own = (t.example as { id?: unknown } | null)?.id;
  const id = t.family === "management" && typeof own === "string" ? own : randomUUID();
  return {
    secret,
    headers: {
      "content-type": "application/json",
      "user-agent": "Bivrotha-Webhooks/1",
      "x-bivrotha-event": t.type,
      "x-bivrotha-delivery": id,
      "x-bivrotha-attempt": "1",
      "x-bivrotha-signature": sign(secret, body, unix),
    },
    body,
  };
}

const FORWARD_HEADERS = [
  "content-type",
  "user-agent",
  "x-bivrotha-event",
  "x-bivrotha-delivery",
  "x-bivrotha-signature",
  "x-bivrotha-batch-id",
];

/** UTF-8 of the whole body at once: per-chunk decoding corrupts a split multibyte character. */
export function bodyText(chunks: Uint8Array[]): string {
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

/**
 * One delivery (local or relayed): check the signature over the exact body, print it in the chosen
 * output mode and forward body and headers unchanged. Returns the HTTP status to answer with.
 */
export async function handleDelivery(
  e: Env,
  d: { method: string; headers: Record<string, string>; body: string },
  opts: {
    secret: string | undefined;
    fwd: string | undefined;
    mode: Mode | undefined;
    first: { v: boolean };
  },
): Promise<number> {
  const sig = d.headers["x-bivrotha-signature"];
  const check = opts.secret
    ? sig
      ? verify(opts.secret, sig, d.body, now())
      : { ok: false, reason: "no signature header" }
    : undefined;
  let status = check && !check.ok ? 401 : 200;
  let forwarded: number | string | null = null;
  if (opts.fwd && status === 200) {
    const headers: Record<string, string> = {};
    for (const k of FORWARD_HEADERS) {
      const v = d.headers[k];
      if (v) headers[k] = v;
    }
    try {
      const r = await e.fetch(opts.fwd, { method: d.method, headers, body: d.body });
      status = r.status;
      forwarded = r.status;
    } catch (err) {
      status = 502;
      forwarded = `failed: ${err instanceof Error ? err.message : err}`;
    }
  }
  const event = d.headers["x-bivrotha-event"] ?? d.method;
  const signature = check ? (check.ok ? "ok" : check.reason) : "unverified";
  if (opts.mode && opts.mode !== "table") {
    const row = { at: new Date().toISOString(), event, signature, status, forwarded, body: d.body };
    e.io.out(streamLine(row, opts.mode, opts.first.v));
    opts.first.v = false;
    return status;
  }
  e.io.out(
    `${new Date().toISOString().slice(11, 19)}  ${event}  ${check ? (check.ok ? "signature ok" : `SIGNATURE ${check.reason}`) : "unverified (no --secret)"}  ${d.body.slice(0, 200)}\n`,
  );
  if (forwarded !== null) e.io.out(`            -> ${opts.fwd} ${forwarded}\n`);
  return status;
}

/**
 * `webhooks listen [--port 8788] [--forward-to http://localhost:3000/hook] [--secret s]`:
 * receives deliveries on 127.0.0.1, checks the signature, prints them and forwards the exact
 * body and headers to the local app. `--relay` (or `--relay-id <id>`) instead subscribes to a
 * hosted relay URL that production destinations can reach (CLI-15).
 */
function listen(e: Env, secret: string | undefined): Promise<number> {
  if (has(e.args, "--relay") || str(e.args, "--relay-id")) return listenRelay(e, secret);
  const port = Number(str(e.args, "--port") ?? 8788);
  const fwd = str(e.args, "--forward-to");
  const mode = explicitMode(e.args);
  const first = { v: true };
  const server = createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c: Uint8Array) => chunks.push(c));
    req.on("end", async () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers))
        if (v !== undefined) headers[k] = Array.isArray(v) ? (v[0] ?? "") : v;
      const status = await handleDelivery(
        e,
        { method: req.method ?? "POST", headers, body: bodyText(chunks) },
        { secret, fwd, mode, first },
      );
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ received: true }));
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () =>
      e.io.err(
        `listening on http://127.0.0.1:${port}${fwd ? `, forwarding to ${fwd}` : ""}${secret ? ", verifying signatures" : ""}. Ctrl-C to stop.\n`,
      ),
    );
    process.on("SIGINT", () => {
      server.close();
      resolve(EXIT.OK);
    });
  });
}

/** `webhooks relay create [--hours 24] | list | delete <id>`: manage hosted relay URLs. */
async function relayCmd(e: Env): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const sub = e.args.pos[2] ?? "list";
  if (sub === "create")
    return c.mgmt("POST", "webhooks/relay", {
      body: { orgId: c.ctx.org, hours: Number(str(e.args, "--hours") ?? 24) },
    });
  if (sub === "list") return c.mgmt("GET", "webhooks/relay");
  if (sub === "delete") {
    const id = need(e.args, 3, "bivrotha webhooks relay delete <relayId>");
    await c.mgmt("DELETE", "webhooks/relay", { query: { relayId: id } });
    return { deleted: id };
  }
  throw usage("bivrotha webhooks relay create [--hours 24] | list | delete <relayId>");
}

/**
 * Subscribe to a relay's SSE stream and handle every delivery like a local one. Without
 * --relay-id a relay is created for the session and deleted on Ctrl-C.
 */
async function listenRelay(e: Env, secret: string | undefined): Promise<number> {
  const c = client(e.ctx(), e.fetch);
  const ctx = c.ctx;
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const fwd = str(e.args, "--forward-to");
  const mode = explicitMode(e.args);
  const first = { v: true };
  let relayId = str(e.args, "--relay-id");
  const own = !relayId;
  if (!relayId) {
    const r = (await c.mgmt("POST", "webhooks/relay", {
      body: { orgId: ctx.org, hours: Number(str(e.args, "--hours") ?? 24) },
    })) as { id: string; url: string; expiresAt: string };
    relayId = r.id;
    e.io.err(`relay URL (until ${r.expiresAt}): ${r.url}\n`);
    e.io.err("point a webhook.cli_relay destination (relay_url) or a webhook at it\n");
  }
  const ctl = new AbortController();
  const stop = async () => {
    ctl.abort();
    if (own) await c.mgmt("DELETE", "webhooks/relay", { query: { relayId } }).catch(() => null);
  };
  const q = `orgId=${encodeURIComponent(ctx.org ?? "")}&relayId=${encodeURIComponent(relayId)}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${ctx.token}`,
    accept: "text/event-stream",
  };
  const how = `${fwd ? `, forwarding to ${fwd}` : ""}${secret ? ", verifying signatures" : ""}`;
  e.io.err(`relay ${relayId}${how}. Ctrl-C to stop.\n`);
  return new Promise((resolve) => {
    process.on("SIGINT", () => {
      void stop().then(() => resolve(EXIT.OK));
    });
    // Reconnect with Last-Event-ID, so nothing received while the stream was down is lost.
    const loop = async () => {
      let last = "";
      for (let attempt = 0; !ctl.signal.aborted; attempt++) {
        try {
          const r = await c.fetch(`${ctx.apiUrl}/api/v1/webhooks/relay?${q}`, {
            headers: last ? { ...headers, "last-event-id": last } : headers,
            signal: ctl.signal,
          });
          if (r.status === 404) throw new CliError(`relay ${relayId} not found`, EXIT.NOT_FOUND);
          if (!r.ok || !r.body) throw new Error(`relay stream: HTTP ${r.status}`);
          attempt = 0;
          const reader = (
            r.body as { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } }
          ).getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const [evs, rest] = parseSse(buf);
            buf = rest;
            for (const ev of evs) {
              if (ev.id) last = ev.id;
              let m: { method?: string; headers?: Record<string, string>; body?: string };
              try {
                m = JSON.parse(ev.data);
              } catch {
                continue;
              }
              await handleDelivery(
                e,
                { method: m.method ?? "POST", headers: m.headers ?? {}, body: m.body ?? "" },
                { secret, fwd, mode, first },
              );
            }
          }
        } catch (err) {
          if (ctl.signal.aborted) break;
          if (err instanceof CliError) {
            e.io.err(`error: ${err.message}\n`);
            await stop();
            return resolve(err.code);
          }
          const why = err instanceof Error ? err.message : String(err);
          e.io.err(`relay stream dropped (${why}); retrying\n`);
          await new Promise<void>((t) => setTimeout(t, Math.min(30_000, 1000 * 2 ** attempt)));
        }
      }
      resolve(EXIT.OK);
    };
    void loop();
  });
}

/** Subcommands that manage the org's webhook endpoints: the `webhook-endpoints` resource handles them. */
const ENDPOINT_VERBS = new Set([
  "create",
  "list",
  "get",
  "update",
  "delete",
  "deliveries",
  "test",
  "event-names",
]);

export const command: Command = {
  names: ["webhooks", "webhook"],
  when: (a) => !ENDPOINT_VERBS.has(a.pos[1] ?? ""),
  run: webhooks,
  help: {
    webhooks: `bivrotha webhooks list|get|create|update|delete|test|deliveries ...   the org's endpoints (webhook-endpoints)
bivrotha webhooks event-names --names current|legacy   switch the audience event names of every endpoint
bivrotha webhooks listen [--port 8788] [--forward-to http://localhost:3000/hook] [--secret s]
bivrotha webhooks verify --secret s --signature 't=..,v1=..' --file body.json [--tolerance 300]
bivrotha webhooks sign --secret s --file body.json
bivrotha webhooks trigger <url> --secret s [--event name] [--data '{...}']
bivrotha webhooks relay create [--hours 24] | list | delete <relayId>
bivrotha webhooks event-types                    every event type a webhook can receive
bivrotha webhooks sample <type> [--secret s]     a signed sample request of one type
bivrotha webhooks delivery <webhookId> <deliveryId>   one delivery with its payload
bivrotha webhooks redeliver <webhookId> <deliveryId>   send one delivery again (same delivery id, x-bivrotha-redelivery: true)
bivrotha webhooks redeliver <webhookId> --since <time> [--until <time>] [--status dead|held|done]   send up to 1000 again after an outage
bivrotha webhooks rotate <webhookId> [--overlap-hours <0-168>]   new signing secret (printed once); the old one keeps signing for the overlap (default 24)
bivrotha webhooks rotate-secret <webhookId>      replace the signing secret at once; the new one is printed once
bivrotha webhooks replay <webhookId> (--since <time> [--until <time>] [--types a,b.*] [--status dead|failed|all] | --after-seq <n> [--limit <n>])
  Secret may come from BIVROTHA_WEBHOOK_SECRET.`,
  },
  complete: {
    webhooks: [...SUBCOMMANDS, "list", "get", "create", "update", "delete", "test", "deliveries"],
  },
};
