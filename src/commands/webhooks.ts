import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Env } from "./env.ts";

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
  const sub = need(a, 1, "bivrotha webhooks listen|verify|sign|trigger");
  const secret = secretOf(e);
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
  throw usage("bivrotha webhooks listen|verify|sign|trigger");
}

/**
 * `webhooks listen [--port 8788] [--forward-to http://localhost:3000/hook] [--secret s]`:
 * receives deliveries (point a webhook destination or a tunnel at it), checks the signature,
 * prints them and forwards the exact body and headers to the local app.
 */
function listen(e: Env, secret: string | undefined): Promise<number> {
  const port = Number(str(e.args, "--port") ?? 8788);
  const fwd = str(e.args, "--forward-to");
  const server = createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = chunks.map((c) => new TextDecoder().decode(c)).join("");
      const h = (k: string) => {
        const v = req.headers[k];
        return Array.isArray(v) ? v[0] : v;
      };
      const sig = h("x-bivrotha-signature");
      const check = secret
        ? sig
          ? verify(secret, sig, body, now())
          : { ok: false, reason: "no signature header" }
        : undefined;
      e.io.out(
        `${new Date().toISOString().slice(11, 19)}  ${h("x-bivrotha-event") ?? req.method}  ${check ? (check.ok ? "signature ok" : `SIGNATURE ${check.reason}`) : "unverified (no --secret)"}  ${body.slice(0, 200)}\n`,
      );
      let status = check && !check.ok ? 401 : 200;
      if (fwd && status === 200) {
        try {
          const headers: Record<string, string> = {};
          for (const k of [
            "content-type",
            "user-agent",
            "x-bivrotha-event",
            "x-bivrotha-delivery",
            "x-bivrotha-signature",
          ]) {
            const v = h(k);
            if (v) headers[k] = v;
          }
          const r = await e.fetch(fwd, { method: req.method ?? "POST", headers, body });
          status = r.status;
          e.io.out(`            -> ${fwd} ${r.status}\n`);
        } catch (err) {
          status = 502;
          e.io.out(`            -> ${fwd} failed: ${err instanceof Error ? err.message : err}\n`);
        }
      }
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
