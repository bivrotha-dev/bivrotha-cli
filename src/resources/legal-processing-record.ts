import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1410;

export const resource: Resource = {
  name: "legal-processing-record",
  aliases: ["processing-record"],
  path: "legal/processing-record",
  verbs: ["list", "get"],
  key: "path",
  singleton: true,
  flagQuery: { "--format": "format" },
  why: {
    create: "the record is generated from your live settings; change the settings instead",
    update: "the record is generated from your live settings; change the settings instead",
    delete: "the record is generated from your live settings; nothing is stored",
  },
  note:
    "list shows the record of processing generated from your live settings (purposes, categories, " +
    "recipients, retention, transfers, DPIA inputs) with its digest; --format md prints the " +
    "Article 30 style document; each export is audited as legal.processing_record_export",
};
