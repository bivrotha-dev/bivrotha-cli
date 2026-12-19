import { EXIT, has, usage } from "../args.ts";
import type { Command } from "../command.ts";
import type { Ctx } from "../ctx.ts";
import { client, type Fetch } from "../http.ts";
import { outputMode, render } from "../output.ts";
import type { Env } from "./env.ts";

/** One step of `GET /properties/{id}/readiness`. */
export interface ReadinessStep {
  id: string;
  order: number;
  title: string;
  /** null only for the manual step. */
  ok: boolean | null;
  manual: boolean;
  detail: string;
  fixUrl: string;
  docsUrl: string;
}
export interface Readiness {
  propertyId: string;
  ready: boolean;
  done: number;
  total: number;
  checkedAt: string;
  steps: ReadinessStep[];
}

const USAGE = `bivrotha readiness [--property <id>] [--json] [--strict]
  The property's readiness checklist: the definition of done of the integration guide plus the
  operational checks (consent receipts still arriving, an alert channel, a monitor on a key
  event, the DPA, no key expiring within 30 days, no key with the full scope). Each open step
  names what to do and the dashboard page that fixes it.
  --property   the property (default: the one selected with \`bivrotha use property\`)
  --strict     exit 1 while any non-manual step is open (for CI)`;

/** The readiness of the context's property. */
export async function fetchReadiness(ctx: Ctx, f: Fetch): Promise<Readiness> {
  if (!ctx.property)
    throw usage("bivrotha readiness --property <id> (or `bivrotha use property <id>`)");
  const path = `properties/${encodeURIComponent(ctx.property)}/readiness`;
  return (await client(ctx, f).mgmt("GET", path)) as Readiness;
}

/** True when a step that the platform can observe is not ok. */
export const isOpen = (s: ReadinessStep) => !s.manual && s.ok !== true;

const mark = (s: ReadinessStep) => (s.ok === true ? "ok  " : s.manual ? "????" : "OPEN");

/** The checklist as text: one line per step, and for an open one where to fix it. */
export function readinessText(r: Readiness): string {
  const lines = r.steps.flatMap((s) => [
    `${mark(s)}  ${String(s.order).padStart(2)}. ${s.title}: ${s.detail}`,
    ...(s.ok === true ? [] : [`          fix: ${s.fixUrl}`]),
  ]);
  const open = r.steps.filter(isOpen).length;
  return `${lines.join("\n")}\n\n${r.done}/${r.total} done; ${
    r.ready ? "ready." : `${open} step(s) open.`
  }\n`;
}

/**
 * `readiness [--property id] [--json] [--strict]` (OP-32). The answer is printed in the chosen
 * output format; with --strict the exit code is 1 while the property is not ready.
 */
export async function readiness(e: Env): Promise<unknown> {
  const r = await fetchReadiness(e.ctx(), e.fetch);
  const mode = outputMode(e.args);
  e.io.out(mode === "table" ? readinessText(r) : render(mode === "csv" ? r.steps : r, mode));
  return has(e.args, "--strict") && !r.ready ? EXIT.ERROR : EXIT.OK;
}

export const command: Command = {
  names: ["readiness"],
  summary: "is the property ready: onboarding and operational checks [--strict]",
  help: { readiness: USAGE },
  run: readiness,
};
