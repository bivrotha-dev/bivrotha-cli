import { type Api, call } from "./apply/client.ts";
import { parseArgs } from "./args.ts";
import { outputMode, render } from "./output.ts";

/** Help lines for `bivrotha flags` and `bivrotha experiments` (FLG-8). */
export const FLAGS_HELP = `  bivrotha flags list --property <id>             flags of a property (ruleset v2)
  bivrotha flags list --stale [--stale-days <n>] --property <id>
                                       only flags that are stale (default window 30 days)
  bivrotha flags get <key> --property <id>        one flag
  bivrotha flags history <key> --property <id> [--limit <n>] [--cursor <c>]
                                       who changed what, newest first
  bivrotha flags stats <key> --property <id> [--days <n>]
                                       evaluations and exposures per variant (default 30 days)
  bivrotha flags copy <key> --property <id> --to <id> [--enable] [--overwrite] [--confirm-prod]
                                       copy a flag to another property of the org (off unless --enable)
  bivrotha flags kill <key> --property <id> --reason <text> [--confirm-prod]
                                       kill switch: off now; SDKs serve the default on refresh
  bivrotha experiments list [--property <id>] [--flag <key>]
  bivrotha experiments results <id>       readout: rates, lift, p-value, guardrails, decision
  bivrotha experiments start <id> [--confirm-prod]
  bivrotha experiments stop <id> [--ship <variant>] [--confirm-prod]
  (all take --api <url> --org <id> and --json | --output table|json|yaml|csv;
   token from BIVROTHA_TOKEN)`;

interface IO {
  out(s: string): void;
}

const opt = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const VALUED = new Set([
  "--property",
  "--reason",
  "--flag",
  "--ship",
  "--to",
  "--days",
  "--stale-days",
  "--limit",
  "--cursor",
  "--api",
  "--org",
  "--output",
  "-o",
]);
const positional = (args: string[]) =>
  args.filter((a, i) => !a.startsWith("-") && !VALUED.has(args[i - 1] ?? ""));
const enc = encodeURIComponent;
const need = (v: string | undefined, usage: string): string => {
  if (!v) throw new Error(`usage: ${usage}`);
  return v;
};

type Row = Record<string, unknown>;
const pct = (v: unknown) => (typeof v === "number" ? `${(v * 100).toFixed(2)}%` : "-");

function flagLine(f: Row): string {
  const rules = Array.isArray(f.rules) ? f.rules.length : 0;
  const state = f.killedAt ? "KILLED" : f.enabled ? "on" : "off";
  const variants = Array.isArray(f.variants)
    ? (f.variants as Row[]).map((v) => `${String(v.key)}:${String(v.weight)}`).join(" ")
    : "";
  const g = Array.isArray(f.guardrails) ? f.guardrails.length : 0;
  const res = f.guardrailResult as Row | null | undefined;
  const guard = g ? `${g} guardrails${res?.breached ? " BREACHED" : ""}` : "unguarded";
  const type = String(f.type ?? "string");
  const share = `${String(f.rolloutPct)}%`;
  const purpose = String(f.purpose ?? "personalization");
  return `${String(f.key)}\t${state}\t${purpose}\t${type}\t${rules} rules\t${share}\t${guard}\t${variants}`;
}

function resultText(r: Row): string {
  const lines = [
    `decision: ${String(r.decision)}${r.winner ? ` (winner ${String(r.winner)})` : ""}`,
    `progress: ${pct(r.progress)} of ${String(r.sampleSizePerVariant ?? "-")} per variant`,
    "variant\texposed\tconverted\trate\tlift\tp-value\tsignificant",
    ...((r.variants as Row[] | undefined) ?? []).map(
      (v) =>
        `${String(v.variant)}\t${String(v.exposed)}\t${String(v.converted)}\t${pct(v.rate)}\t${pct(v.lift)}\t${
          typeof v.pValue === "number" ? v.pValue.toFixed(4) : "-"
        }\t${v.significant ? "yes" : "no"}`,
    ),
    ...((r.variants as Row[] | undefined) ?? []).flatMap((v) =>
      ((v.revenueByCurrency as Row[] | undefined) ?? []).map(
        (m) =>
          `revenue ${String(v.variant)} ${String(m.currency)}: ${String(m.total)} total, ${Number(
            m.perExposed,
          ).toFixed(2)} per exposed, lift ${pct(m.lift)}`,
      ),
    ),
    ...((r.guardrails as Row[] | undefined) ?? []).map(
      (g) =>
        `guardrail ${String(g.event)} in ${String(g.variant)}: ${pct(g.change)}${g.breached ? " BREACHED" : ""}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

/** `bivrotha flags ...` and `bivrotha experiments ...`; returns the exit code. */
export async function runFlags(
  cmd: "flags" | "experiments",
  rest: string[],
  io: IO,
  api: Api,
): Promise<number> {
  const [sub = "", ...args] = rest;
  const pos = positional(args);
  const prop = opt(args, "--property");
  const a: Api = { ...api, confirmProd: args.includes("--confirm-prod") };
  const parsed = parseArgs(args);
  const mode = outputMode(parsed);
  const json = mode !== "table";
  // Single objects default to JSON; an explicit --output (table included) wins.
  const explicit = parsed.flags.has("--output") || parsed.flags.has("-o");
  const print = (v: unknown) => io.out(render(v, json || explicit ? mode : "json"));
  if (cmd === "flags") {
    const p = () => `flags?propertyId=${enc(need(prop, `bivrotha flags ${sub} --property <id>`))}`;
    if (sub === "list") {
      const q = args.includes("--stale") ? "&stale=true" : "";
      const days = opt(args, "--stale-days");
      const rows =
        ((await call(a, "GET", `${p()}${q}${days ? `&staleDays=${enc(days)}` : ""}`)) as
          | Row[]
          | null) ?? [];
      if (json) print(rows);
      else io.out(rows.length ? `${rows.map(flagLine).join("\n")}\n` : "no flags\n");
      return 0;
    }
    if (sub === "get") {
      const key = need(pos[0], "bivrotha flags get <key> --property <id>");
      const id = enc(need(prop, "bivrotha flags get <key> --property <id>"));
      print(await call(a, "GET", `flags/${enc(key)}?propertyId=${id}`));
      return 0;
    }
    if (sub === "history" || sub === "stats") {
      const usage = `bivrotha flags ${sub} <key> --property <id>`;
      const key = need(pos[0], usage);
      const q = new URLSearchParams({ propertyId: need(prop, usage) });
      for (const [flag, name] of [
        ["--limit", "limit"],
        ["--cursor", "cursor"],
        ["--days", "days"],
      ] as const) {
        const v = opt(args, flag);
        if (v) q.set(name, v);
      }
      print(await call(a, "GET", `flags/${enc(key)}/${sub}?${q}`));
      return 0;
    }
    if (sub === "copy") {
      const usage = "bivrotha flags copy <key> --property <id> --to <id> [--enable] [--overwrite]";
      const key = need(pos[0], usage);
      const id = enc(need(prop, usage));
      const toPropertyId = need(opt(args, "--to"), usage);
      print(
        await call(a, "POST", `flags/${enc(key)}/copy?propertyId=${id}`, {
          toPropertyId,
          enabled: args.includes("--enable"),
          overwrite: args.includes("--overwrite"),
        }),
      );
      return 0;
    }
    if (sub === "kill") {
      const key = need(pos[0], "bivrotha flags kill <key> --property <id> --reason <text>");
      const reason = need(opt(args, "--reason"), "bivrotha flags kill <key> --reason <text>");
      const id = enc(need(prop, "bivrotha flags kill <key> --property <id>"));
      print(await call(a, "POST", `flags/${enc(key)}/kill?propertyId=${id}`, { reason }));
      return 0;
    }
  } else {
    if (sub === "list") {
      const q = new URLSearchParams();
      if (prop) q.set("propertyId", prop);
      const flag = opt(args, "--flag");
      if (flag) q.set("flagKey", flag);
      const rows = ((await call(a, "GET", `experiments?${q}`)) as Row[] | null) ?? [];
      if (json) print(rows);
      else
        io.out(
          rows.length
            ? `${rows.map((e) => `${String(e.id)}\t${String(e.status)}\t${String(e.flagKey)}\t${String(e.name)}`).join("\n")}\n`
            : "no experiments\n",
        );
      return 0;
    }
    const id = enc(need(pos[0], `bivrotha experiments ${sub} <id>`));
    if (sub === "results") {
      const r = (await call(a, "GET", `experiments/${id}/results`)) as Row;
      if (json) print(r);
      else io.out(resultText(r));
      return 0;
    }
    if (sub === "start") {
      print(await call(a, "POST", `experiments/${id}/start`));
      return 0;
    }
    if (sub === "stop") {
      const ship = opt(args, "--ship");
      print(await call(a, "POST", `experiments/${id}/stop`, ship ? { ship } : {}));
      return 0;
    }
  }
  throw new Error(`unknown command: bivrotha ${cmd} ${sub}\n${FLAGS_HELP}`);
}
