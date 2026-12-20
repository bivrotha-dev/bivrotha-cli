import { type Args, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";
import { ENTRIES_HELP, ENTRY_VERBS, preferenceEntries } from "./preferences-entries.ts";

export const PREFERENCES_HELP = `bivrotha preferences set <subject> key=value ... [--group g] [--source s] [--note n] [--notice-version v]
bivrotha preferences get <subject> [--group g|*]
bivrotha preferences topics list
bivrotha preferences topics set <key> --label l [--description d] [--email|--no-email] [--sms|--no-sms]
                                [--push|--no-push] [--in-app|--no-in-app] [--chat|--no-chat] [--required]
bivrotha preferences topics remove <key>
  --group stores the channel switches for one group (a store, a brand, a business account); a
  channel opt-in with --source/--note records a group-scoped consent receipt, which is not org
  consent. Topics are what people choose between in the preference centre; a required topic
  ignores a pause and a topic opt-out. Defaults are yours to choose (none are set for you).
  A key may be an aspect key: commerce.favorite_brands=Acme is the same record as brand=Acme.
${ENTRIES_HELP}`;

const CHANNELS = ["email", "sms", "push", "in-app", "chat"] as const;

/** `key=value` pairs to the values body: true/false/null/numbers as such, anything else a string. */
export function valuesOf(pairs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    if (i < 1) throw usage("bivrotha preferences set <subject> key=value ...");
    const k = p.slice(0, i);
    const v = p.slice(i + 1);
    out[k] =
      v === "true"
        ? true
        : v === "false"
          ? false
          : v === "null"
            ? null
            : /^-?\d+(\.\d+)?$/.test(v)
              ? Number(v)
              : v;
  }
  return out;
}

/** The consent record of a group opt-in, from flags; undefined when none is given. */
export function consentOf(a: Args): Record<string, string> | undefined {
  const c: Record<string, string> = {};
  const source = str(a, "--source");
  const note = str(a, "--note");
  const notice = str(a, "--notice-version");
  if (source !== undefined) c.source = source;
  if (note !== undefined) c.note = note;
  if (notice !== undefined) c.noticeVersion = notice;
  return Object.keys(c).length ? c : undefined;
}

/** A topic row from flags: `--email` on, `--no-email` off, absent leaves the channel unset. */
export function topicOf(a: Args, key: string): Record<string, unknown> {
  const defaults: Record<string, boolean> = {};
  for (const c of CHANNELS) {
    const name = c.replace("-", "_");
    if (has(a, `--${c}`)) defaults[name] = true;
    if (has(a, `--no-${c}`)) defaults[name] = false;
  }
  const label = str(a, "--label");
  if (!label) throw usage("bivrotha preferences topics set <key> --label <label>");
  return {
    key,
    label,
    description: str(a, "--description") ?? "",
    defaults,
    required: has(a, "--required"),
  };
}

type Topics = { topics?: Record<string, unknown>[] };

export async function preferences(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1];
  if (ENTRY_VERBS.includes(sub ?? "")) return preferenceEntries(e);
  if (sub === "topics") {
    const act = a.pos[2] ?? "list";
    const cur = ((await c.mgmt("GET", "preferences/topics")) as Topics | null)?.topics ?? [];
    if (act === "list") return { topics: cur };
    const key = need(a, 3, `bivrotha preferences topics ${act} <key>`);
    const rest = cur.filter((t) => t.key !== key);
    if (act === "remove") return c.mgmt("PUT", "preferences/topics", { body: { topics: rest } });
    if (act === "set")
      return c.mgmt("PUT", "preferences/topics", { body: { topics: [...rest, topicOf(a, key)] } });
    throw usage(PREFERENCES_HELP);
  }
  const subject = need(a, 2, `bivrotha preferences ${sub} <subject>`);
  const group = str(a, "--group");
  if (sub === "get") return c.mgmt("GET", "profiles/preferences", { query: { subject, group } });
  const values = valuesOf(a.pos.slice(3));
  if (!Object.keys(values).length) throw usage("bivrotha preferences set <subject> key=value ...");
  const consent = consentOf(a);
  return c.mgmt("PUT", "profiles/preferences", {
    query: { subject, group },
    body: { values, ...(consent ? { consent } : {}) },
  });
}

export const command: Command = {
  names: ["preferences", "prefs"],
  // `preferences list|put|...` are the preference-definition resource's own words
  when: (a) => ["set", "get", "topics", ...ENTRY_VERBS].includes(a.pos[1] ?? ""),
  run: preferences,
  summary: "preferences set|get|topics   group preferences, topics and the preference registry",
  help: { preferences: PREFERENCES_HELP },
  complete: { preferences: ["set", "get", "topics", ...ENTRY_VERBS] },
};
