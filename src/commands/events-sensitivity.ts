import { readFileSync } from "node:fs";
import { type Args, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SENSITIVITY_USE = `bivrotha events sensitivity-check (--file items.json | --data '{...}') [--property <id>] [--locale de-AT]
  The verdict ingest would give each entry (clean, redact, sensitive_item or quarantine) under the
  property's sensitiveItems and sensitiveAllow, with the findings, and a summary by category and
  term. Nothing is stored. The file is a JSON array of catalog items ({id, title, category, brand,
  description}) or an object {events: [{eventName, attributes}], items: [...], texts: [...]};
  at most 1,000 entries in total. A title, name, category or description is about the item (a
  sensitive_item keeps the event); under keep brand is never scanned; free text still quarantines.
bivrotha events sensitive-terms [--list-version <n>]
  The term list with each term's languages, strength and scope, and the descriptor-field rule.`;

/** The body of `events sensitivity-check`: an array is the items; an object is sent as written. */
export function sensitivityBody(a: Args): Record<string, unknown> {
  const file = str(a, "--file");
  const data = str(a, "--data");
  if (!file && !data) throw usage(SENSITIVITY_USE);
  let v: unknown;
  try {
    v = JSON.parse(file ? readFileSync(file, "utf8") : String(data));
  } catch {
    throw usage(`${file ? "--file" : "--data"} must hold JSON\n${SENSITIVITY_USE}`);
  }
  const body: Record<string, unknown> = Array.isArray(v)
    ? { items: v }
    : v && typeof v === "object"
      ? { ...(v as object) }
      : {};
  if (!Object.keys(body).length)
    throw usage(`the body must be an array or an object\n${SENSITIVITY_USE}`);
  const property = str(a, "--property");
  const locale = str(a, "--locale");
  return {
    ...body,
    ...(property ? { propertyId: property } : {}),
    ...(locale ? { locale } : {}),
  };
}

/** `events sensitivity-check` (MK-51): POST /events/sensitivity-check. */
export function sensitivityCheck(e: Env): Promise<unknown> {
  return client(e.ctx(), e.fetch).mgmt("POST", "events/sensitivity-check", {
    body: sensitivityBody(e.args),
  });
}

/** `events sensitive-terms` (MK-51): GET /events/sensitive-terms. */
export function eventSensitiveTerms(e: Env): Promise<unknown> {
  const v = str(e.args, "--list-version");
  return client(e.ctx(), e.fetch).mgmt("GET", "events/sensitive-terms", {
    query: v ? { version: v } : {},
  });
}
