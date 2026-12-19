import { readFileSync } from "node:fs";
import { has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const BATCH_USE = `bivrotha recommend batch --body file.json [--subject <id>] [--dedupe] [--purpose p]
  Several rails in one call (POST /v1/recommend/batch, RC-48): one lookup however many rails.
  file.json is {"requests":[{"slot":"home-hero"},{"slot":"home-new","limit":8}]} with one to ten
  rails, each a recommend body; the person (subject, purpose, seenIds, context, consent) is stated
  once, in the file or by --subject / --purpose. --dedupe runs the rails in order and keeps an item in
  the first rail that picks it. The answer has one entry per rail, in order: its items, or
  {error, message, fields} for a rail that alone was refused.`;

/** The batch body: the file first, the flags on top. Exported for the tests. */
export function batchBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const file = str(a, "--body") ?? str(a, "--file");
  if (!file) throw usage(BATCH_USE);
  let body: unknown;
  try {
    body = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw usage(`--body must be a JSON file (${(err as Error).message})\n${BATCH_USE}`);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw usage(`the body must be a JSON object\n${BATCH_USE}`);
  const subject = str(a, "--subject");
  const purpose = str(a, "--purpose");
  return {
    ...(body as Record<string, unknown>),
    ...(subject ? { subject } : {}),
    ...(purpose ? { purpose } : {}),
    ...(has(a, "--dedupe") ? { dedupe: true } : {}),
  };
}

/** `recommend batch --body file.json` (RC-48). Not a command of its own: `recommend` (lookup.ts) passes `batch` here. */
export function recommendBatch(e: Env): Promise<unknown> {
  if (has(e.args, "--help")) return Promise.resolve(BATCH_USE);
  return client(e.ctx(), e.fetch).edge("POST", "v1/recommend/batch", { body: batchBody(e) });
}
