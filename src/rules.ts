import { RULES } from "./rules.generated.ts";

/** One code of GET /v1/rules (network/internal/edge/rules.v1.json), the same shape the edge serves. */
export interface RuleEntry {
  code: string;
  kind: "rule" | "reason" | "error";
  origin: "edge" | "engine";
  appliesTo: string[];
  statuses: string[];
  retryable: boolean;
  action: "retry" | "fix_sender" | "fix_config" | "none";
  fix: string;
  pattern?: string;
  /** Old spellings of the code: no longer sent, found on receipts stored before the rename. */
  deprecatedAliases?: string[];
}

/** The entry a code resolves to: the exact code, else the composite form it matches (bot:ua:curl/ is bot:ua:<token>). */
export function lookupRule(code: string): RuleEntry | undefined {
  return (
    RULES.find((r) => r.code === code || r.deprecatedAliases?.includes(code)) ??
    RULES.find((r) => r.pattern && new RegExp(r.pattern).test(code))
  );
}

/** The one-sentence advice for a fate or receipt reason, or undefined when the registry does not know it. */
export const fixFor = (code: string | undefined): string | undefined =>
  code ? lookupRule(code)?.fix : undefined;

/** `rules` rows for people: one line per code. */
export const ruleRow = (r: RuleEntry): Record<string, unknown> => ({
  code: r.code,
  kind: r.kind,
  origin: r.origin,
  statuses: r.statuses.join(","),
  retry: r.retryable ? "yes" : "no",
  action: r.action,
  fix: r.fix,
});

export { RULES };
