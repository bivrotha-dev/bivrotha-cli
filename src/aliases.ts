/**
 * Command aliases (DX): short forms of repetitive flows. Built-ins ship with the CLI; users add
 * their own with `bivrotha alias set` (stored as `aliases` in config.json). An alias is only the
 * first word, replaced by the words of its command; it never shadows a real command or resource,
 * and it does not expand again (no loops).
 */

/** Same words as the long form; listed in the CLI reference. */
export const BUILTIN_ALIASES: Record<string, string> = {
  switch: "use",
  tail: "events tail",
  send: "events send",
  diff: "plan",
};

/** Words of a command line as a shell would split them: whitespace, with '...' and "..." grouping. */
export function splitWords(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/** The argv with its first word replaced when it is an alias that no command or resource owns. */
export function expandAlias(
  argv: string[],
  user: Record<string, string> | undefined,
  known: (name: string) => boolean,
): string[] {
  const first = argv[0];
  if (!first || first.startsWith("-") || known(first)) return argv;
  const def = user?.[first] ?? BUILTIN_ALIASES[first];
  return def ? [...splitWords(def), ...argv.slice(1)] : argv;
}

/** The user's aliases from config.json, ignoring anything that is not a name -> string map. */
export function aliasesOf(cfg: { aliases?: unknown }): Record<string, string> {
  const a = cfg.aliases;
  if (!a || typeof a !== "object") return {};
  return Object.fromEntries(Object.entries(a).filter(([, v]) => typeof v === "string")) as Record<
    string,
    string
  >;
}
