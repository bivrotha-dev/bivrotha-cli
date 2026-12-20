import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { CliError, EXIT, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const TEST_USE = `bivrotha consent test-webhook --property <id> --cmp <adapter> --file <body.json> --kid <kid> --signature <base64> --timestamp <unix seconds>
  Runs a consent platform's webhook payload through the consent service's real checks and names the one that fails.
  Nothing is stored, no replay is recorded. The body's property_id must be --property.`;
const SNIPPET_USE = "bivrotha consent snippet --property <id> [--cmp <window global>]";

const prop = (e: Env): string => {
  const p = str(e.args, "--property") ?? e.ctx().property;
  if (!p) throw usage(`${TEST_USE}\n(--property or BIVROTHA_PROPERTY_ID is required)`);
  return p;
};

/** `consent test-webhook`: POST /consent/cmp-keys/test; exits 5 (invalid) when a check fails. */
export async function testWebhook(e: Env): Promise<unknown> {
  const a = e.args;
  const file = str(a, "--file");
  const cmp = str(a, "--cmp");
  const kid = str(a, "--kid");
  const signature = str(a, "--signature");
  const timestamp = str(a, "--timestamp");
  if (!file || !cmp || !kid || !signature || !timestamp) throw usage(TEST_USE);
  const body = readFileSync(file, "utf8");
  const r = (await client(e.ctx(), e.fetch).mgmt("POST", "consent/cmp-keys/test", {
    body: { propertyId: prop(e), cmp, headers: { kid, timestamp, signature }, body },
  })) as { ok?: boolean; failed?: string | null };
  if (r?.ok === false) {
    e.io.out(`${JSON.stringify(r, null, 2)}\n`);
    throw new CliError(`check failed: ${r.failed ?? "unknown"}`, EXIT.INVALID);
  }
  return r;
}

/** `consent snippet`: the browser init lines for the property's effective category map. */
export async function snippet(e: Env): Promise<unknown> {
  const property = prop(e);
  const s = (await client(e.ctx(), e.fetch).mgmt("GET", "consent/settings", {
    query: { propertyId: property },
  })) as { effectiveCategoryMap?: Record<string, string[]> };
  const map = JSON.stringify(s.effectiveCategoryMap ?? {}, null, 2).replaceAll("\n", "\n    ");
  const global = str(e.args, "--cmp") ?? "YourCmp";
  return [
    `import { init } from "@bivrotha/sdk";`,
    "",
    "init({",
    `  propertyKey: "bvp_...", // property ${property}`,
    "  consent: {",
    `    global: "${global}", // the window global of your consent platform`,
    `    categoryMap: ${map},`,
    "  },",
    "});",
  ].join("\n");
}

/** The signed fields of `consent set --sign-key <pem> --kid <kid>` (CS-23); the key never leaves the machine. */
export function signedFields(
  e: Env,
  subject: string,
  grant: readonly string[],
  deny: readonly string[],
  noticeVersion: string,
): Record<string, unknown> {
  const pem = str(e.args, "--sign-key");
  if (!pem) return {};
  const kid = str(e.args, "--kid");
  if (!kid)
    throw usage("bivrotha consent set <subject> --purpose p --sign-key <key.pem> --kid <kid>");
  const want = new Map<string, boolean>();
  for (const p of grant) want.set(p.toLowerCase(), true);
  for (const p of deny) want.set(p.toLowerCase(), false);
  const receiptId = randomUUID();
  const issuedAtMs = Date.now();
  const lines = [...want.keys()].sort().map((p) => `${want.get(p) ? "g" : "d"}:${p}\n`);
  const message = `${receiptId}\n${subject}\n${noticeVersion}\n${lines.join("")}t:${issuedAtMs}\n`;
  const signature = sign(null, Buffer.from(message), createPrivateKey(readFileSync(pem, "utf8")));
  return { receiptId, issuedAtMs, kid, signature: signature.toString("hex") };
}
