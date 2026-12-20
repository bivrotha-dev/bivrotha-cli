import { need } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); next to `custom-aspects`. */
export const order = 383;

const USAGE = "bivrotha aspect-mappings delete <event|*> <sourcePath> <aspect>";

// PF-52: stored mappings from a field of the org's events to a standard aspect.
export const resource: Resource = {
  name: "aspect-mappings",
  aliases: ["aspectMappings", "aspect-mapping"],
  path: "aspects/mappings",
  verbs: ["list", "create", "update"],
  create: "PUT",
  update: "PUT-collection",
  key: "event",
  flagQuery: { "--event": "event", "--aspect": "aspect" },
  why: {
    get: "list shows every mapping (--event, --aspect narrow it)",
  },
  custom: {
    delete: (c, a) =>
      c.mgmt("DELETE", "aspects/mappings", {
        query: {
          event: need(a, 2, USAGE),
          sourcePath: need(a, 3, USAGE),
          aspect: need(a, 4, USAGE),
        },
      }),
    // set <event|*> <sourcePath> <aspect> [--data '{"valueMap":{...},"unit":"inch"}']
    set: (c, a) => {
      const what = "bivrotha aspect-mappings set <event|*> <sourcePath> <aspect> [--data json]";
      return c.mgmt("PUT", "aspects/mappings", {
        body: {
          ...readBody(a),
          event: need(a, 2, what),
          sourcePath: need(a, 3, what),
          aspect: need(a, 4, what),
        },
      });
    },
  },
  note:
    "your org's stored field-to-aspect mappings: list [--event e] [--aspect key]; " +
    'create --data \'{"event":"listing_created","sourcePath":"/shipMode","aspect":"marketplace_seller.fulfilment_method","valueMap":{"self":"self_ship"}}\' ' +
    "(the same PUT replaces a mapping); delete <event|*> <sourcePath> <aspect>. " +
    "Also: `bivrotha aspects suggest` finds aspects for your fields, `bivrotha aspects map set|rm|list`",
};
