import { type Api, ApiError, call, fetchPolicy, findApproval } from "../apply/client.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { explicitMode, render } from "../output.ts";
import type { Env } from "./env.ts";

/**
 * `bivrotha promote --from <property> --to <property> [--only flags,sdkConfig] [--dry-run] [--yes]`
 * (OP-16): the settings of one property set down on another, as the server plans them
 * (`POST /properties/{id}/promote`). The plan and its digest come from the server, so the digest
 * printed here is the one a config approval is bound to and the one the dashboard and the MCP tool
 * show for the same change. Without `--yes` it prints the plan and asks; `--dry-run` only prints it.
 * (`bivrotha promote <fromEnv> <toEnv>` keeps working: it copies between the properties of two
 * named environments of the CLI profile.)
 */

const SECTIONS = ["flags", "sdkConfig", "eventPolicy", "consent", "network"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PlannedChange {
  op: "create" | "update" | "delete";
  kind: string;
  name: string;
  fields: string[];
}

interface Plan {
  changes: PlannedChange[];
  planDigest: string;
  applied: boolean;
  kept: { kind: string; name: string; field: string }[];
}

/** A property id, or a property name looked up in the org. */
async function propertyId(api: Api, ref: string): Promise<string> {
  if (UUID.test(ref)) return ref;
  const rows = (await call(api, "GET", "properties")) as { id?: string; name?: string }[] | null;
  const list = Array.isArray(rows) ? rows : [];
  const hit = list.filter((p) => p.name === ref);
  if (hit.length === 1 && hit[0]?.id) return hit[0].id;
  if (hit.length > 1)
    throw new CliError(`${ref}: more than one property has that name, use its id`, EXIT.USAGE);
  throw new CliError(`${ref}: no such property in this org`, EXIT.NOT_FOUND);
}

/** Mirrors the server's sensitiveChanges for whole kinds and `kind.field` entries. */
function gated(sensitiveKinds: readonly string[], changes: readonly PlannedChange[]) {
  return changes.filter((c) =>
    sensitiveKinds.some((s) => {
      const [k, f] = s.split(".", 2);
      return k === c.kind && (!f || c.op !== "update" || c.fields.includes(f));
    }),
  );
}

export function formatPlanned(p: Plan, from: string, to: string): string {
  const sym = { create: "+", update: "~", delete: "-" };
  const lines = p.changes.map(
    (c) =>
      `${sym[c.op]} ${c.kind}/${c.name} (${c.op})${c.fields.length ? `: ${c.fields.join(", ")}` : ""}`,
  );
  for (const k of p.kept)
    lines.push(`kept: ${k.kind}/${k.name}.${k.field} stays as the target has it`);
  const n = (o: string) => p.changes.filter((c) => c.op === o).length;
  return (
    `${p.changes.length ? lines.join("\n") : `No changes. ${to} already matches ${from}.`}\n\n` +
    `Promote ${from} -> ${to}: ${n("create")} to create, ${n("update")} to update.\n` +
    `planDigest ${p.planDigest}\n`
  );
}

export async function promoteCommand(e: Env): Promise<number> {
  const a = e.args;
  const U =
    "bivrotha promote --from <property> --to <property> [--only flags,sdkConfig,eventPolicy,consent,network] [--dry-run] [--yes] [--confirm-env prod] [--request-approval]";
  const fromRef = str(a, "--from");
  const toRef = str(a, "--to");
  if (!fromRef || !toRef) throw usage(U);
  const only = str(a, "--only")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of only ?? [])
    if (!SECTIONS.includes(s)) throw usage(`--only: one or more of ${SECTIONS.join(",")}`);
  const ctx = e.ctx();
  if (!ctx.token) throw new CliError("not logged in", EXIT.AUTH);
  const api: Api = { base: ctx.apiUrl, token: ctx.token, org: ctx.org, http: e.fetch };
  const from = await propertyId(api, fromRef);
  const to = await propertyId(api, toRef);
  const path = `properties/${encodeURIComponent(from)}/promote`;
  const body = { to, ...(only?.length ? { only } : {}) };
  const plan = (await call(api, "POST", path, { ...body, dryRun: true })) as Plan;
  const mode = explicitMode(a);
  if (mode && mode !== "table") e.io.out(render({ schemaVersion: 1, from, to, ...plan }, mode));
  else e.io.out(formatPlanned(plan, fromRef, toRef));
  if (!plan.changes.length) return EXIT.OK;
  if (has(a, "--dry-run")) return has(a, "--detailed-exitcode") ? EXIT.USAGE : EXIT.OK;

  // the sensitive changes need an approval bound to this digest, found as `apply` finds it
  const policy = await fetchPolicy(api);
  const sens = policy.requireApproval ? gated(policy.sensitiveKinds, plan.changes) : [];
  let approvalId: string | undefined;
  if (sens.length) {
    const found = await findApproval(api, plan.planDigest, sens);
    if (found?.status === "approved") approvalId = found.id;
    else if (has(a, "--request-approval") && !found) {
      const made = (await call(api, "POST", "config/approvals", {
        planDigest: plan.planDigest,
        summary: plan.changes,
        comment: `promote ${fromRef} -> ${toRef}`,
      })) as { id: string };
      e.io.err(
        `approval requested (${made.id}); an approver runs: bivrotha approval approve ${made.id}\n`,
      );
      return EXIT.APPROVAL;
    } else {
      e.io.err(
        `${sens.map((c) => `${c.kind}/${c.name}`).join(", ")} need a second approver` +
          `${found ? ` (approval ${found.id} is ${found.status})` : ": run again with --request-approval"}\n`,
      );
      return EXIT.APPROVAL;
    }
  }
  if (!has(a, "--yes", "-y")) {
    if (!e.io.confirm) throw new CliError("not a terminal: pass --yes", EXIT.ERROR);
    if (!(await e.io.confirm(`Promote ${plan.changes.length} change(s) into ${toRef}?`)))
      return EXIT.ERROR;
  }
  const confirmEnv = str(a, "--confirm-env");
  try {
    await call(
      api,
      "POST",
      path,
      { ...body, dryRun: false, planDigest: plan.planDigest },
      {
        ...(approvalId ? { "x-config-approval": approvalId } : {}),
        ...(confirmEnv ? { "x-confirm-environment": confirmEnv } : {}),
      },
    );
  } catch (err) {
    if (err instanceof ApiError && err.code === "confirm_environment_prod")
      throw new CliError(
        `${toRef} is a prod property: pass --confirm-env prod to change it`,
        EXIT.USAGE,
      );
    throw err;
  }
  e.io.err(`promoted ${plan.changes.length} change(s) into ${toRef}\n`);
  return EXIT.OK;
}

export const command: Command = {
  names: ["promote"],
  // `promote <fromEnv> <toEnv>` is the environment form (commands/config.ts)
  when: (a) => has(a, "--from") || has(a, "--to"),
  run: promoteCommand,
};
