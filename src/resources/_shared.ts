import type { Resource } from "./_types.ts";

/** Shared by the billing resources. Files here that start with "_" are not resources. */
export const READ_ONLY_BILLING: NonNullable<Resource["why"]> = {
  create: "billing data is computed from metered usage, not written by hand",
  update:
    "billing data is computed from metered usage; change the plan with `bivrotha billing-identity`",
  delete: "billing records are kept for accounting",
};
