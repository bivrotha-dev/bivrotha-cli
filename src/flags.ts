import { type Api, call } from "./apply/client.ts";
import { parseArgs } from "./args.ts";
import { outputMode, render } from "./output.ts";

/** Help lines for `bivrotha flags` and `bivrotha experiments` (FLG-8). */
export const FLAGS_HELP = `  bivrotha flags list --property <id>             flags of a property (ruleset v2)
  bivrotha flags get <key> --property <id>        one flag
  bivrotha flags kill <key> --property <id> --reason <text> [--confirm-prod]
                                       kill switch: off now; SDKs serve the default on refresh
  bivrotha experiments list [--property <id>] [--flag <key>]
  bivrotha experiments results <id>       readout: every metric with lift, p-value and interval, sample ratio, guardrails, decision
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
  const state = f.killed_at ? "KILLED" : f.enabled ? "on" : "off";
  const variants = Array.isArray(f.variants)
    ? (f.variants as Row[]).map((v) => `${String(v.key)}:${String(v.weight)}`).join(" ")
    : "";
  const g = Array.isArray(f.guardrails) ? f.guardrails.length : 0;
  const res = f.guardrail_result as Row | null | undefined;
  const guard = g ? `${g} guardrails${res?.breached ? " BREACHED" : ""}` : "unguarded";
  const type = String(f.type ?? "string");
  const share = `${String(f.rollout_pct)}%`;
  const purpose = String(f.purpose ?? "personalization");
  return `${String(f.key)}\t${state}\t${purpose}\t${type}\t${rules} rules\t${share}\t${guard}\t${variants}`;
}

const shares = (m: unknown) =>
  Object.entries((m as Record<string, number> | undefined) ?? {})
    .map(([k, v]) => `${k} ${(v * 100).toFixed(1)}%`)
    .join(", ");
const n3 = (v: unknown) => (typeof v === "number" ? v.toFixed(3) : "-");

/** The interval of a variant's difference to the control, as the readout gives it (AJ-79). */
function ciText(ci: Row | null | undefined): string {
  if (!ci) return "-";
  const kind = ci.always_valid ? "always valid" : "fixed horizon";
  return `${pct(ci.diff_low)} to ${pct(ci.diff_high)} (${(Number(ci.level) * 100).toFixed(1)}%, ${kind})`;
}

function resultText(r: Row): string {
  const variants = (r.variants as Row[] | undefined) ?? [];
  const srm = r.srm as Row | null | undefined;
  const lines = [
    `decision: ${String(r.decision)}${r.winner ? ` (winner ${String(r.winner)})` : ""}`,
    `progress: ${pct(r.progress)} of ${String(r.sample_size_per_variant ?? "-")} per variant`,
    ...(r.method
      ? [
          `method: ${String(r.method)}${r.analysis ? ` (${String(r.analysis)} analysis)` : ""}`,
        ]
      : []),
    ...(srm
      ? [
          srm.ok
            ? `sample ratio: ok${srm.p_value == null ? " (too few people to test)" : ` (p ${Number(srm.p_value).toFixed(4)})`}`
            : `sample ratio: MISMATCH${srm.reason === "unknown_variant" ? " (unknown variant)" : ` (p ${Number(srm.p_value).toExponential(1)})`}, expected ${shares(srm.expected)}; observed ${shares(srm.observed)}. The readout is invalid.`,
        ]
      : []),
    ...((r.warnings as Row[] | undefined) ?? []).map(
      (w) =>
        `warning: ${String(w.code)}${Array.isArray(w.fields) ? ` (${(w.fields as string[]).join(", ")})` : ""}${w.at ? ` at ${String(w.at)}` : ""}`,
    ),
    "variant\texposed\tconverted\trate\tlift\tp-value\tsignificant",
    ...variants.map(
      (v) =>
        `${String(v.variant)}\t${String(v.exposed)}\t${String(v.converted)}\t${pct(v.rate)}\t${pct(v.lift)}\t${
          typeof v.p_value === "number" ? v.p_value.toFixed(4) : v.hidden_until_sample ? "hidden" : "-"
        }\t${v.significant ? "yes" : "no"}`,
    ),
    ...variants
      .filter((v) => v.ci || v.hidden_until_sample)
      .map(
        (v) =>
          `interval ${String(v.variant)}: ${v.hidden_until_sample ? "hidden until the planned sample" : ciText(v.ci as Row)}`,
      ),
    ...variants.flatMap((v) =>
      ((v.metrics as Row[] | undefined) ?? []).map(
        (m) =>
          `metric ${String(v.variant)} ${String(m.key)} (${String(m.kind)}): n ${String(m.n)}, mean ${n3(m.mean)}, variance ${n3(m.variance)}, lift ${pct(m.lift)}, p ${
            typeof m.p_value === "number" ? m.p_value.toFixed(4) : m.hidden_until_sample ? "hidden" : "-"
          }, interval ${
            typeof m.ci_low === "number" && typeof m.ci_high === "number"
              ? `${n3(m.ci_low)} to ${n3(m.ci_high)}`
              : "-"
          }${m.note ? ` [${String(m.note)}]` : ""}`,
      ),
    ),
    ...variants.flatMap((v) =>
      ((v.revenue_by_currency as Row[] | undefined) ?? []).map(
        (m) =>
          `revenue ${String(v.variant)} ${String(m.currency)}: ${String(m.total)} total, ${Number(
            m.per_exposed,
          ).toFixed(2)} per exposed, lift ${pct(m.lift)}`,
      ),
    ),
    ...((r.guardrails as Row[] | undefined) ?? []).map(
      (g) =>
        `guardrail ${String(g.event)}${g.direction === "rise" ? " (rise)" : ""} in ${String(g.variant)}: ${
          g.change == null ? "from 0" : pct(g.change)
        }${g.breached ? " BREACHED" : ""}`,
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
      const rows = ((await call(a, "GET", p())) as Row[] | null) ?? [];
      if (json) print(rows);
      else io.out(rows.length ? `${rows.map(flagLine).join("\n")}\n` : "no flags\n");
      return 0;
    }
    if (sub === "get") {
      const key = need(pos[0], "bivrotha flags get <key> --property <id>");
      const f = (((await call(a, "GET", p())) as Row[] | null) ?? []).find((x) => x.key === key);
      if (!f) throw new Error(`flag ${key} not found`);
      print(f);
      return 0;
    }
    if (sub === "kill") {
      const key = need(pos[0], "bivrotha flags kill <key> --property <id> --reason <text>");
      const reason = need(opt(args, "--reason"), "bivrotha flags kill <key> --reason <text>");
      const id = enc(need(prop, "bivrotha flags kill <key> --property <id>"));
      print(await call(a, "POST", `flags/kill?propertyId=${id}&key=${enc(key)}`, { reason }));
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
