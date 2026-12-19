import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 420;

export const resource: Resource = {
  name: "model-preview",
  aliases: ["warehouse-model-preview", "model-previews"],
  path: "warehouse/models/preview",
  verbs: ["create"],
  key: "path",
  why: {
    list: "a preview is computed on request and not stored",
    get: "a preview is computed on request and not stored",
    update: "a preview is computed on request and not stored",
    delete: "a preview is computed on request and not stored",
  },
  note:
    "create --file model.yaml previews an unsaved model (the body of `models create`), create --data " +
    '\'{"modelId":"<id>"}\' a saved one; add "limit" (default 20, at most 100). Answers the columns, the ' +
    "event each sample row would become, the rows a sync would reject and why, and estimatedRows; nothing " +
    "is staged or sent.",
};
