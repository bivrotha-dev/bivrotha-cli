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
  bivrotha experiments list [--property <id>] [--flag <key>] [--archived]
  bivrotha experiments results <id> [--by <dimension>] [--from <date>] [--to <date>] [--interval day]
                                       readout: every metric with lift, p-value and interval, sample ratio, guardrails, decision;
                                       --by splits it by country, device, attr.<key>, subject_age ...; --interval day: the lift per day
  bivrotha experiments start <id> [--confirm-prod]
  bivrotha experiments pause <id> [--confirm-prod]      flag off; paused time is not counted
  bivrotha experiments resume <id> [--confirm-prod]     flag on again; SDKs send their exposures again
  bivrotha experiments stop <id> [--ship <variant>] [--disable-flag] [--confirm-prod]
  bivrotha experiments archive <id>       hide a finished experiment from the list
  bivrotha experiments unarchive <id>
  bivrotha experiments clone <id>         a new draft with the same design (run it again)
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
  const layers = layerLines(f).length ? `\t${layerLines(f).join("; ")}` : "";
  return `${String(f.key)}\t${state}\t${purpose}\t${type}\t${rules} rules\t${share}\t${guard}\t${variants}${layers}`;
}

/** AJ-74: what a flag requires and which exclusion range it owns, one line each; empty for neither. */
export function layerLines(f: Row): string[] {
  const pre = Array.isArray(f.prerequisites) ? (f.prerequisites as Row[]) : [];
  const lines = pre.map((p) => `requires ${String(p.flag)} = ${String(p.variant)}`);
  if (f.exclusionGroup)
    lines.push(
      `exclusion group ${String(f.exclusionGroup)}: ${String(f.exclusionShare)}% (range ${String(
        f.exclusionLo,
      )} to ${String(f.exclusionHi)})`,
    );
  return lines;
}

const shares = (m: unknown) =>
  Object.entries((m as Record<string, number> | undefined) ?? {})
    .map(([k, v]) => `${k} ${(v * 100).toFixed(1)}%`)
    .join(", ");
const n3 = (v: unknown) => (typeof v === "number" ? v.toFixed(3) : "-");

/** AJ-82: `--by` answers one block per group, `--interval day` one line per day and variant. */
function slicedText(r: Row): string | null {
  if (Array.isArray(r.groups)) {
    const rows = (r.groups as Row[]).flatMap((g) =>
      ((g.variants as Row[] | undefined) ?? []).map(
        (v) =>
          `${String(g.value)}\t${String(v.variant)}\t${String(v.exposed)}\t${String(v.converted)}\t${pct(v.rate)}\t${pct(v.lift)}\t${typeof v.pValue === "number" ? v.pValue.toFixed(4) : "-"}\t${v.significant ? "yes" : "no"}`,
      ),
    );
    return `by ${String(r.by)}: ${String(r.comparisons)} comparisons, each tested at alpha ${String(r.alphaAdjusted)}\n${String(r.note ?? "")}\ngroup\tvariant\texposed\tconverted\trate\tlift\tp-value\tsignificant\n${rows.join("\n")}\n`;
  }
  if (Array.isArray(r.series)) {
    const rows = (r.series as Row[]).flatMap((d) =>
      ((d.variants as Row[] | undefined) ?? []).map(
        (v) =>
          `${String(d.to)}\t${String(v.variant)}\t${String(v.exposed)}\t${n3(v.mean)}\t${pct(v.lift)}\t${v.ci ? ciText(v.ci as Row) : "-"}`,
      ),
    );
    return `${String(r.metric)} by day\nday\tvariant\texposed\tmean\tlift\tinterval\n${rows.join("\n")}\n`;
  }
  return null;
}

/** The interval of a variant's difference to the control, as the readout gives it (AJ-79). */
function ciText(ci: Row | null | undefined): string {
  if (!ci) return "-";
  const kind = ci.alwaysValid ? "always valid" : "fixed horizon";
  return `${pct(ci.diffLow)} to ${pct(ci.diffHigh)} (${(Number(ci.level) * 100).toFixed(1)}%, ${kind})`;
}

function resultText(r: Row): string {
  const variants = (r.variants as Row[] | undefined) ?? [];
  const srm = r.srm as Row | null | undefined;
  const lines = [
    `decision: ${String(r.decision)}${r.winner ? ` (winner ${String(r.winner)})` : ""}`,
    `progress: ${pct(r.progress)} of ${String(r.sampleSizePerVariant ?? "-")} per variant`,
    ...(r.method
      ? [`method: ${String(r.method)}${r.analysis ? ` (${String(r.analysis)} analysis)` : ""}`]
      : []),
    ...(srm
      ? [
          srm.ok
            ? `sample ratio: ok${srm.pValue == null ? " (too few people to test)" : ` (p ${Number(srm.pValue).toFixed(4)})`}`
            : `sample ratio: MISMATCH${srm.reason === "unknown_variant" ? " (unknown variant)" : ` (p ${Number(srm.pValue).toExponential(1)})`}, expected ${shares(srm.expected)}; observed ${shares(srm.observed)}. The readout is invalid.`,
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
          typeof v.pValue === "number" ? v.pValue.toFixed(4) : v.hiddenUntilSample ? "hidden" : "-"
        }\t${v.significant ? "yes" : "no"}`,
    ),
    ...variants
      .filter((v) => v.ci || v.hiddenUntilSample)
      .map(
        (v) =>
          `interval ${String(v.variant)}: ${v.hiddenUntilSample ? "hidden until the planned sample" : ciText(v.ci as Row)}`,
      ),
    ...variants.flatMap((v) =>
      ((v.metrics as Row[] | undefined) ?? []).map(
        (m) =>
          `metric ${String(v.variant)} ${String(m.key)} (${String(m.kind)}): n ${String(m.n)}, mean ${n3(m.mean)}, variance ${n3(m.variance)}, lift ${pct(m.lift)}, p ${
            typeof m.pValue === "number"
              ? m.pValue.toFixed(4)
              : m.hiddenUntilSample
                ? "hidden"
                : "-"
          }, interval ${
            typeof m.ciLow === "number" && typeof m.ciHigh === "number"
              ? `${n3(m.ciLow)} to ${n3(m.ciHigh)}`
              : "-"
          }${m.note ? ` [${String(m.note)}]` : ""}`,
      ),
    ),
    ...variants.flatMap((v) =>
      ((v.revenueByCurrency as Row[] | undefined) ?? []).map(
        (m) =>
          `revenue ${String(v.variant)} ${String(m.currency)}: ${String(m.total)} total, ${Number(
            m.perExposed,
          ).toFixed(2)} per exposed, lift ${pct(m.lift)}`,
      ),
    ),
    ...((r.guardrails as Row[] | undefined) ?? []).map(
      (g) =>
        `guardrail ${String(g.event)}${g.direction === "rise" ? " (rise)" : ""} in ${String(g.variant)}: ${
          g.change == null ? "from 0" : pct(g.change)
        }${g.breached ? " BREACHED" : ""}`,
    ),
    ...((r.overlaps as Row[] | undefined) ?? []).map((o) => {
      const x = o.interaction as Row | undefined;
      const lift = (k: string) => pct((x?.[k] as Row | undefined)?.lift);
      return (
        `overlap ${String(o.name)} (flag ${String(o.flagKey)}): ${String(o.sharedSubjects)} shared, ${String(o.sharedPct)}%` +
        `${o.sameExclusionGroup ? ", same exclusion group" : ""}` +
        `${x ? `, lift ${lift("inOtherControl")} in its control vs ${lift("inOtherTreated")} in its treated arms${typeof x.pValue === "number" ? `, p ${x.pValue.toFixed(4)}` : ""}${x.significant ? " INTERACTS" : ""}` : ""}`
      );
    }),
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
      // the flag as the API returns it: prerequisites, exclusionGroup, exclusionShare and the range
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
      if (args.includes("--archived")) q.set("archived", "true");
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
      const q = new URLSearchParams();
      for (const [flag, name] of [
        ["--by", "by"],
        ["--from", "from"],
        ["--to", "to"],
        ["--interval", "interval"],
      ] as const) {
        const v = opt(args, flag);
        if (v) q.set(name, v);
      }
      const r = (await call(a, "GET", `experiments/${id}/results${q.size ? `?${q}` : ""}`)) as Row;
      if (json) print(r);
      else io.out(slicedText(r) ?? resultText(r));
      return 0;
    }
    if (sub === "start") {
      print(await call(a, "POST", `experiments/${id}/start`));
      return 0;
    }
    if (sub === "stop") {
      const ship = opt(args, "--ship");
      const disableFlag = args.includes("--disable-flag");
      print(
        await call(a, "POST", `experiments/${id}/stop`, {
          ...(ship ? { ship } : {}),
          ...(disableFlag ? { disableFlag } : {}),
        }),
      );
      return 0;
    }
    if (["pause", "resume", "archive", "unarchive", "clone"].includes(sub)) {
      print(await call(a, "POST", `experiments/${id}/${sub}`));
      return 0;
    }
  }
  throw new Error(`unknown command: bivrotha ${cmd} ${sub}\n${FLAGS_HELP}`);
}
