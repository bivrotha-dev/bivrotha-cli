import { describe, expect, it } from "vitest";
import { BUILTIN_ALIASES, splitWords } from "./aliases.ts";
import { COMMAND_HELP, HELP } from "./cli.ts";
import { COMMAND_LIST } from "./commands/index.generated.ts";
import { EXAMPLES, resourceExamples } from "./examples.ts";
import { COMMANDS, GLOBAL_FLAGS } from "./meta.ts";
import { findResource, RESOURCES, VERB_ALIASES } from "./resources.ts";

const NAMES = new Set([
  ...Object.keys(COMMANDS),
  ...COMMAND_LIST.flatMap((c) => c.names),
  ...RESOURCES.flatMap((r) => [r.name, ...(r.aliases ?? [])]),
]);
const flagsIn = (t: string) => new Set(t.match(/--[a-z][\w-]*/g) ?? []);

/** What is wrong with an example line, or undefined when its command, sub-command and flags exist. */
function problem(line: string): string | undefined {
  const at = line.indexOf("bv ");
  if (at < 0) return "does not run bv";
  const text = line.slice(at + 3).split(/\)| >| \|/)[0] ?? "";
  const words = splitWords(text);
  let first = words[0] ?? "";
  if (first.startsWith("-")) return GLOBAL_FLAGS.includes(first) ? undefined : `no flag ${first}`;
  if (BUILTIN_ALIASES[first]) {
    words.splice(0, 1, ...splitWords(BUILTIN_ALIASES[first] ?? ""));
    first = words[0] ?? "";
  }
  if (!NAMES.has(first)) return `unknown command ${first}`;
  const pos = words.filter((w) => !w.startsWith("-"));
  const second = pos[1];
  const r = findResource(first);
  const help = new Set([
    ...GLOBAL_FLAGS,
    ...flagsIn(COMMAND_HELP[first] ?? ""),
    // plan and apply share flags; pull is export
    ...(["plan", "apply"].includes(first) ? flagsIn(COMMAND_HELP.plan ?? "") : []),
    ...(first === "pull" ? flagsIn(COMMAND_HELP.export ?? "") : []),
    ...flagsIn(COMMAND_HELP[`${first} ${second}`] ?? ""),
    // a resource takes the generic verbs and list flags of the main help
    ...(r ? flagsIn(HELP) : []),
    ...(r ? flagsIn(JSON.stringify(r)) : []),
    ...(r ? ["--data", "--file", "--name"] : []),
  ]);
  {
    const verbs = new Set([
      ...(COMMANDS[first] ?? []),
      ...(r?.verbs ?? []),
      ...Object.keys(r?.actions ?? {}),
      ...Object.keys(r?.custom ?? {}),
      ...Object.keys(VERB_ALIASES),
    ]);
    // `profile <subject>` takes a subject, `help <topic>` a topic; a command with no sub-commands takes arguments
    const open = (!r && !COMMANDS[first]?.length) || ["profile", "help"].includes(first);
    if (second && !open && !verbs.has(second)) return `${first} has no sub-command ${second}`;
  }
  for (const w of words)
    if (w.startsWith("--") && !help.has(w.split("=")[0] ?? w))
      return `${first} has no flag ${w} in its help`;
  return undefined;
}

describe("every help example is a real command line", () => {
  const lines = [
    ...Object.entries(EXAMPLES).flatMap(([k, ls]) => ls.map((l) => [k, l] as const)),
    // a resource that has examples of its own shows those, not the generic ones
    ...RESOURCES.filter((r) => !EXAMPLES[r.name]).flatMap((r) =>
      resourceExamples(r).map((l) => [r.name, l] as const),
    ),
  ];
  it.each(lines)("%s: %s", (_k, line) => {
    expect(problem(line)).toBeUndefined();
  });

  it("the checker rejects a wrong command, sub-command and flag", () => {
    expect(problem("bv nope")).toMatch(/unknown command/);
    expect(problem("bv events sned x")).toMatch(/no sub-command/);
    expect(problem("bv audiences zap")).toMatch(/no sub-command zap/);
    expect(problem("bv plan x.yaml --bogus")).toMatch(/no flag --bogus/);
  });
});
