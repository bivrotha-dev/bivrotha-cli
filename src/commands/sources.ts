import { type Args, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const FLAGS = ["--kind", "--origins", "--app-ids", "--tags"];
/** The flags of `sources update` (EV-71): the controls the edge enforces per source. */
const UPDATE_FLAGS = [
  "--paused",
  "--allowed-events",
  "--allowed-ips",
  "--schema-mode",
  "--rate-per-second",
  "--daily-budget",
  "--test-mode",
  "--skew-correction",
  "--origins",
  "--app-ids",
  "--tags",
];
const list = (a: Args, flag: string) => {
  const v = str(a, flag);
  return v === undefined
    ? undefined
    : v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
};

/** The POST /sources body: --data/--file/--name as for any resource, then the flags over it. */
export function sourceBody(a: Args, property?: string): Record<string, unknown> {
  const body: Record<string, unknown> = { ...readBody(a) };
  const set = (k: string, v: unknown) => {
    if (v !== undefined) body[k] = v;
  };
  set("kind", str(a, "--kind"));
  set("allowedOrigins", list(a, "--origins"));
  set("appIds", list(a, "--app-ids"));
  set("tags", list(a, "--tags"));
  if (body.propertyId === undefined) set("propertyId", property);
  return body;
}

/** `--flag` or `--flag=true|false` as a boolean. */
const flag = (a: Args, k: string): boolean | undefined => {
  if (!has(a, k)) return undefined;
  const v = str(a, k);
  if (v === undefined || v === "true") return true;
  if (v === "false") return false;
  throw usage(`${k} or ${k}=false`);
};
/** `--flag on|off` as a boolean. */
const onOff = (a: Args, k: string): boolean | undefined => {
  const v = str(a, k);
  if (v === undefined) {
    if (has(a, k)) throw usage(`${k} on|off`);
    return undefined;
  }
  if (v !== "on" && v !== "off") throw usage(`${k} on|off`);
  return v === "on";
};
/** `--flag <n>` as an integer; `none` clears the limit (null). */
const limit = (a: Args, k: string): number | null | undefined => {
  const v = str(a, k);
  if (v === undefined) return undefined;
  if (v === "none") return null;
  if (!/^[1-9][0-9]*$/.test(v)) throw usage(`${k} <n> or ${k} none`);
  return Number(v);
};

/** The PATCH /sources/{id} body: --data/--file/--name, then the flags over it. */
export function sourceUpdateBody(a: Args): Record<string, unknown> {
  const body: Record<string, unknown> = { ...readBody(a) };
  const set = (k: string, v: unknown) => {
    if (v !== undefined) body[k] = v;
  };
  set("paused", flag(a, "--paused"));
  set("allowedEvents", list(a, "--allowed-events"));
  set("allowedIps", list(a, "--allowed-ips"));
  const mode = str(a, "--schema-mode");
  if (mode !== undefined && !["off", "warn", "quarantine", "reject", "none"].includes(mode))
    throw usage("--schema-mode off|warn|quarantine|reject|none");
  set("schemaMode", mode === "none" ? null : mode);
  set("ratePerSecond", limit(a, "--rate-per-second"));
  set("dailyBudget", limit(a, "--daily-budget"));
  set("testMode", onOff(a, "--test-mode"));
  set("skewCorrection", onOff(a, "--skew-correction"));
  set("allowedOrigins", list(a, "--origins"));
  set("appIds", list(a, "--app-ids"));
  set("tags", list(a, "--tags"));
  return body;
}

/**
 * `sources create` with flags: `--kind public --property <id> --origins a.com --app-ids com.example.app`.
 * `sources update <id>` with flags: `--paused`, `--allowed-events a,b`, `--allowed-ips 10.0.0.0/8`,
 * `--schema-mode reject`, `--rate-per-second 50`, `--daily-budget 100000`, `--test-mode on`,
 * `--skew-correction off`. Every other `sources ...` (and a create or update with only --data) is the
 * sources resource.
 */
export const command: Command = {
  names: ["sources", "source"],
  when: (a) =>
    (a.pos[1] === "create" && has(a, ...FLAGS)) ||
    (a.pos[1] === "update" && has(a, ...UPDATE_FLAGS)),
  run: (e) => {
    const ctx = e.ctx();
    const c = client(ctx, e.fetch);
    if (e.args.pos[1] === "update") {
      const id = e.args.pos[2];
      if (!id) throw usage("bivrotha sources update <id> [--paused] [--allowed-events a,b] ...");
      return c.mgmt("PATCH", `sources/${encodeURIComponent(id)}`, {
        body: sourceUpdateBody(e.args),
      });
    }
    return c.mgmt("POST", "sources", { body: sourceBody(e.args, ctx.property) });
  },
};
