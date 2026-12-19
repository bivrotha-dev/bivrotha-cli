import type { Config, Item } from "../apply/plan.ts";
import { canonicalCatalogId } from "../catalog-ids.generated.ts";
import { importPlan } from "../schema.ts";

export interface ImportReport {
  config: Config;
  mapped: Record<string, number>;
  unmapped: string[];
}

/**
 * Segment destination slug -> canonical catalog id (the driver id under network/internal/destinations/catalog,
 * checked by apply.test.ts). Segment slugs vary per connection mode, so extend with `--map slug=catalogId`;
 * the id may be an alias (`meta_capi`), the config always gets the canonical one (`ads.meta_capi`).
 */
export const DEFAULT_CATALOG_MAP: Record<string, string> = {
  "google-analytics-4-web": "ads.ga4_mp",
  "actions-google-analytics-4": "ads.ga4_mp",
  "facebook-conversions-api": "ads.meta_capi",
  "actions-facebook-conversions-api": "ads.meta_capi",
  "actions-google-enhanced-conversions": "ads.google_ads",
  "tiktok-conversions": "ads.tiktok_events",
  "linkedin-conversions": "ads.linkedin_capi",
  "snap-conversions-api": "ads.snap_capi",
  "pinterest-conversions-api": "ads.pinterest_capi",
  "reddit-conversions-api": "ads.reddit_capi",
  hubspot: "crm.hubspot",
  salesforce: "crm.salesforce",
  klaviyo: "crm.klaviyo",
  mailchimp: "crm.mailchimp",
  braze: "crm.braze",
  "customer-io": "crm.customerio",
  iterable: "crm.iterable",
  intercom: "crm.intercom",
  slack: "chat.slack",
  zendesk: "crm.zendesk",
  rudderstack: "crm.rudderstack",
  // RudderStack destinationDefinition.name values (lowercased)
  ga4: "ads.ga4_mp",
  facebook_conversions: "ads.meta_capi",
  hs: "crm.hubspot",
  salesforce_v2: "crm.salesforce",
  customerio: "crm.customerio",
};

const SECRET = /key|secret|token|password|credential/i;
type Obj = Record<string, unknown>;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
// Segment puts the type in metadata.slug or type; RudderStack in source/destinationDefinition.name.
const kindOf = (x: Obj, def: string) =>
  String((x.metadata as Obj)?.slug ?? x.type ?? (x[def] as Obj)?.name ?? "").toLowerCase();
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** Segment/RudderStack workspace export -> config-as-code plus a dry-run report of everything that did not convert. */
export function importSegment(
  workspace: unknown,
  catalogMap: Record<string, string> = DEFAULT_CATALOG_MAP,
): ImportReport {
  const w = (workspace ?? {}) as Obj;
  const config: Config = {};
  const unmapped: string[] = [];

  config.sources = arr(w.sources).flatMap((s): Item[] => {
    const name = String(s.name ?? s.slug ?? "");
    if (!name) {
      unmapped.push("source: missing name");
      return [];
    }
    return [{ name: slugify(name), kind: kindOf(s, "sourceDefinition") }];
  });

  // RudderStack nests each source's destinations inside the source.
  const dests = [...arr(w.destinations), ...arr(w.sources).flatMap((s) => arr(s.destinations))];
  config.destinations = dests.flatMap((d): Item[] => {
    const name = String(d.name ?? "");
    const slug = kindOf(d, "destinationDefinition");
    const mapped = catalogMap[slug];
    const catalogId = mapped && canonicalCatalogId(mapped);
    if (!name || !catalogId) {
      unmapped.push(`destination ${name || "?"}: no catalog entry for "${slug}"`);
      return [];
    }
    const config: Record<string, string> = {};
    for (const [k, v] of Object.entries((d.settings ?? d.config ?? {}) as Obj)) {
      if (SECRET.test(k))
        unmapped.push(`destination ${name}.${k}: secret not exported, set it manually`);
      else if (["string", "number", "boolean"].includes(typeof v)) config[k] = String(v);
      else unmapped.push(`destination ${name}.${k}: non-scalar setting`);
    }
    if (d.enabled === false)
      unmapped.push(`destination ${name}: disabled in source, imported as-is`);
    return [{ name: slugify(name), catalogId, config }];
  });

  config.schemas = [];
  for (const plan of arr(w.tracking_plans ?? w.trackingPlans)) {
    const r = importPlan(plan);
    unmapped.push(
      ...r.unmapped.map((u) => `tracking plan ${plan.name ?? ""}: ${u}`.replace("  ", " ")),
    );
    for (const s of r.schemas)
      config.schemas.push({ name: s.title as string, jsonSchema: s as unknown as Obj });
  }

  config.audiences = arr(w.audiences ?? w.computed_traits).flatMap((a): Item[] => {
    const name = String(a.name ?? "");
    if (!name) {
      unmapped.push("audience: missing name");
      return [];
    }
    // Segment audience definitions are a proprietary query tree; we keep it verbatim for manual review.
    unmapped.push(
      `audience ${name}: definition copied as 'sourceDefinition', rebuild rules manually`,
    );
    return [{ name: slugify(name), sourceDefinition: a.definition ?? null }];
  });

  for (const k of ["warehouses", "functions", "transformations"])
    if (arr(w[k]).length)
      unmapped.push(`${k}: ${arr(w[k]).length} item(s) not supported by import`);

  const mapped = Object.fromEntries(
    Object.entries(config).map(([k, v]) => [k, (v as Item[]).length]),
  );
  return { config, mapped, unmapped };
}

export const formatReport = (r: ImportReport): string =>
  `${Object.entries(r.mapped)
    .map(([k, n]) => `${k}: ${n} mapped`)
    .join(
      "\n",
    )}\n${r.unmapped.length} unmapped:\n${r.unmapped.map((u) => `  unmapped ${u}`).join("\n")}\n`;
