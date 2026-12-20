import { type Api, ctxOf } from "./client.ts";
import { traitBody } from "./kinds/_lib.ts";
import type { Change } from "./plan.ts";

/** A name in an audience definition that matches nothing the org has (AJ-14). Never an error. */
export interface PlanWarning {
  resource: string;
  path: string;
  code: string;
  name: string;
  suggestion?: string | undefined;
  message?: string | undefined;
}

interface Answer {
  warnings?: {
    code?: string;
    path?: string;
    name?: string;
    event?: string;
    suggestion?: string;
    message?: string;
  }[];
}

/**
 * Asks the server which names in the audiences a plan would write match nothing (POST
 * /audiences/preview answers `warnings`). Read-only; an old server or a failed call says nothing.
 */
export async function planWarnings(api: Api, changes: Change[]): Promise<PlanWarning[]> {
  const ctx = ctxOf(api);
  const out: PlanWarning[] = [];
  for (const c of changes) {
    const d = c.desired as Record<string, unknown> | undefined;
    // PF-86: a new or changed computed trait is tried on the stored events; the warnings say why a
    // count would be 0 (a path no event carries, an event nobody sent)
    if (c.kind === "computedTraits" && c.op !== "delete" && d) {
      const a = (await ctx
        .call("POST", "computed-traits/preview", { definition: traitBody(d), sample: 100 })
        .catch(() => null)) as Answer | null;
      for (const w of a?.warnings ?? [])
        if (w.code)
          out.push({
            resource: `computedTraits/${c.name}`,
            path: w.path ?? "",
            code: w.code,
            name: w.name ?? w.path ?? w.event ?? "",
            ...(w.message ? { message: w.message } : {}),
          });
      continue;
    }
    const def = d?.definition as { root?: unknown } | undefined;
    if (
      c.kind !== "audiences" ||
      c.op === "delete" ||
      !d ||
      !def ||
      typeof def !== "object" ||
      !def.root
    )
      continue;
    const body = {
      definition: d.definition,
      ...(typeof d.purpose === "string" ? { purpose: d.purpose } : {}),
      ...(typeof d.usage === "string" ? { usage: d.usage } : {}),
      ...(typeof d.kMin === "number" ? { kMin: d.kMin } : {}),
      leaves: false,
    };
    const a = (await ctx
      .call("POST", "audiences/preview", body)
      .catch(() => null)) as Answer | null;
    // the always_true / always_false notes carry no name; plan reports names only
    for (const w of a?.warnings ?? [])
      if (w.code && w.name)
        out.push({
          resource: `audiences/${c.name}`,
          path: (w.path ?? "").replace(/^definition\./, ""),
          code: w.code,
          name: w.name,
          ...(w.suggestion ? { suggestion: w.suggestion } : {}),
          ...(w.message ? { message: w.message } : {}),
        });
  }
  return out;
}

/** `warning audiences/vips root.children.1.predicate.name: unknown_event purchse (did you mean purchase?)` */
export const formatWarning = (w: PlanWarning): string =>
  `warning ${w.resource} ${w.path}: ${w.code} ${w.name}${w.suggestion ? ` (did you mean ${w.suggestion}?)` : ""}`;
