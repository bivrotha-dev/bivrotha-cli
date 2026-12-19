// `bivrotha generate --biome <out.grit>`: the tracking plan as a Biome 2 GritQL plugin, the
// counterpart of the `bivrotha/known-event` ESLint rule (@bivrotha/eslint-plugin). Biome has no type
// information, so the pattern matches calls by their callee name and checks the literal event name.
import { DEFAULT_CALLS } from "./emit-langs.ts";
import type { Schema } from "./schema.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\./g, "[.]");

/**
 * Grit file that reports `track("name")` calls whose name is not in the plan. `calls` adds wrapper
 * names (`analytics.track`); a name matches behind any receiver, like `generate --check`.
 */
export function emitBiomeGrit(schemas: Schema[], calls: string[] = []): string {
  const names = [...new Set(schemas.map((s) => s.title).filter((t): t is string => !!t))].sort();
  if (!names.length) throw new Error("the tracking plan has no events to write a Biome rule from");
  const callee = [...new Set([...DEFAULT_CALLS, ...calls.map((c) => c.trim()).filter(Boolean)])]
    .map((c) => c.split(".").map(esc).join("[.]"))
    .join("|");
  const q = "[\\x22\\x27\\x60]";
  const known = names.map(esc).join("|");
  return `// Generated from the Bivrotha tracking plan. Do not edit; re-run \`bivrotha generate --biome\`.
// Reports track("name") calls whose event is not in the plan (the same check as the ESLint rule
// bivrotha/known-event). Enable it in biome.json: { "plugins": ["./bivrotha-events.grit"] }
language js;

\`$fn($name, $...)\` where {
  $fn <: r"^(?:.*[.])?(?:${callee})$",
  $name <: r"^${q}[A-Za-z0-9_.:-]+${q}$",
  $name <: not r"^${q}(?:${known})${q}$",
  register_diagnostic(
    span = $name,
    message = "bivrotha/known-event: this event is not in the tracking plan, so the service would quarantine it.",
    severity = "error"
  )
}
`;
}
