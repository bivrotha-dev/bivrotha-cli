import { describe, expect, it } from "vitest";
import {
  emitAugment,
  emitFlags,
  emitProto,
  emitTypeScript,
  emitValidators,
  emitZod,
  flagDefs,
} from "./emit.ts";
import {
  bumpSatisfies,
  diffSchemas,
  importPlan,
  type RegistryRow,
  registryToSchemas,
  type Schema,
  validateEventSchema,
} from "./schema.ts";

const base: Schema = {
  type: "object",
  title: "purchase",
  "x-version": "1.0.0",
  properties: {
    id: { type: "string" },
    qty: { type: "integer" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["id"],
  additionalProperties: false,
};

describe("compat", () => {
  it("added optional field is minor", () => {
    const n = { ...base, properties: { ...base.properties, note: { type: "string" as const } } };
    expect(diffSchemas(base, n).level).toBe("minor");
  });
  it("removed field, new required, type change are major", () => {
    expect(diffSchemas(base, { ...base, properties: { id: { type: "string" } } }).level).toBe(
      "major",
    );
    expect(diffSchemas(base, { ...base, required: ["id", "qty"] }).level).toBe("major");
    expect(
      diffSchemas(base, { ...base, properties: { ...base.properties, qty: { type: "string" } } })
        .level,
    ).toBe("major");
  });
  it("identical is none; bump check", () => {
    expect(diffSchemas(base, base).level).toBe("none");
    expect(bumpSatisfies("1.0.0", "1.1.0", "minor")).toBe(true);
    expect(bumpSatisfies("1.0.0", "1.1.0", "major")).toBe(false);
    expect(bumpSatisfies("1.4.0", "2.0.0", "major")).toBe(true);
  });
});

describe("validate and emit", () => {
  it("rejects bad schemas", () => {
    expect(validateEventSchema({ ...base, title: "Bad Name" }).length).toBeGreaterThan(0);
    expect(validateEventSchema({ ...base, required: ["nope"] }).length).toBeGreaterThan(0);
    expect(validateEventSchema(base)).toEqual([]);
  });
  it("emits TypeScript and proto", () => {
    const ts = emitTypeScript([base]);
    expect(ts).toContain("export interface PurchaseAttributes");
    expect(ts).toContain("id: string;");
    expect(ts).toContain("qty?: number;");
    expect(ts).toContain("tags?: Array<string>;");
    const p = emitProto([base]);
    expect(p).toContain("message Purchase {");
    expect(p).toContain("repeated string tags = 3;");
  });
});

describe("importPlan", () => {
  it("converts a Segment plan and reports unmapped items", () => {
    const r = importPlan({
      rules: {
        events: [
          {
            name: "Order Completed",
            rules: {
              properties: {
                context: { properties: { ip: {} } },
                properties: {
                  required: ["order_id"],
                  properties: {
                    order_id: { type: "string" },
                    total: { type: ["number", "null"] },
                    meta: { type: "object" },
                  },
                },
              },
            },
          },
          { description: "nameless" },
        ],
      },
    });
    expect(r.schemas).toHaveLength(1);
    expect(r.schemas[0]).toMatchObject({ title: "order_completed", required: ["order_id"] });
    expect(Object.keys(r.schemas[0]?.properties ?? {})).toEqual(["order_id", "total"]);
    expect(validateEventSchema(r.schemas[0])).toEqual([]);
    expect(r.unmapped).toHaveLength(3);
  });
});

const obj = (properties: Record<string, Schema>): Schema => ({ type: "object", properties });

/** The same plan and expected file as sdk/js/test/codegen/codegen.test.ts: both generators must write it. */
const ROWS: RegistryRow[] = [
  { eventName: "signup", version: 1, jsonSchema: obj({ a: { type: "string" } }) },
  {
    eventName: "signup",
    version: 2,
    jsonSchema: {
      ...obj({ plan: { type: "string", enum: ["free", "pro"] }, seats: { type: "integer" } }),
      required: ["plan"],
    },
  },
  {
    eventName: "checkout_done",
    version: 1,
    jsonSchema: {
      ...obj({
        order_id: { type: "string" },
        total: { type: "number" },
        items: {
          type: "array",
          items: { ...obj({ id: { type: "string" }, qty: { type: "integer" } }), required: ["id"] },
        },
        meta: { ...obj({ src: { type: "string" } }), additionalProperties: true },
      }),
      description: "Order paid",
      required: ["order_id"],
    },
  },
];
const AUGMENT = `// Generated from the Bivrotha tracking plan. Do not edit; re-run \`bivrotha generate\`.

export type Events = {
  /** Order paid */
  checkout_done: {
    order_id: string;
    total?: number;
    items?: Array<{
      id: string;
      qty?: number;
    }>;
    meta?: {
      src?: string;
      [key: string]: unknown;
    };
  };
  signup: {
    plan: "free" | "pro";
    seats?: number;
  };
};

declare module "@bivrotha/sdk" {
  interface Register {
    events: Events;
  }
}

declare module "@bivrotha/node" {
  interface Register {
    events: Events;
  }
}
`;

describe("typed events and flags (DX-24, DX-60, DX-61)", () => {
  it("registryToSchemas keeps the latest version of each event, sorted by name", () => {
    const s = registryToSchemas(ROWS);
    expect(s.map((x) => x.title)).toEqual(["checkout_done", "signup"]);
    expect(Object.keys(s[1]?.properties ?? {})).toEqual(["plan", "seats"]);
    expect(registryToSchemas({ items: [{ title: "a", properties: {} }] })).toEqual([
      { type: "object", title: "a", properties: {} },
    ]);
    expect(() => registryToSchemas({ nope: 1 })).toThrow(/array of schemas/);
  });
  it("ts-augment: the Events alias and one declare module block per package", () => {
    expect(emitAugment(registryToSchemas(ROWS), ["@bivrotha/sdk", "@bivrotha/node"])).toBe(AUGMENT);
    const def = emitAugment(registryToSchemas(ROWS));
    expect(def.match(/declare module/g)).toHaveLength(1);
    expect(def).toContain('declare module "@bivrotha/sdk" {');
    expect(emitAugment(registryToSchemas(ROWS), [])).not.toContain("declare module");
  });
  it("ts and ts-augment name the same events and fields", () => {
    const schemas = registryToSchemas(ROWS);
    // every `name:` / `name?:` key of the file: the event names and each field
    const keys = (src: string) => {
      const own = src.split("declare module")[0] ?? "";
      const found = [...own.matchAll(/^\s+"?([A-Za-z_]\w*)"?\??: /gm)].map((m) => m[1]);
      return found.sort();
    };
    const next = keys(emitAugment(schemas));
    expect(next).toEqual(keys(emitTypeScript(schemas)));
    expect(next).toContain("checkout_done");
    expect(next).toContain("order_id");
  });
  it("validators: each event's JSON Schema, as const", () => {
    const out = emitValidators(registryToSchemas(ROWS.slice(0, 2)));
    expect(out).toContain("export const schemas = {\n  signup: {");
    expect(out).toContain('"required": [\n      "plan"\n    ]');
    expect(out.trimEnd().endsWith("} as const;")).toBe(true);
  });
  it("zod: one z.object per event from the same fields", () => {
    const out = emitZod(registryToSchemas(ROWS));
    expect(out).toContain('import { z } from "zod";');
    expect(out).toContain('plan: z.enum(["free", "pro"]),');
    expect(out).toContain("seats: z.number().int().optional(),");
    expect(out).toContain("export const Signup = z.object({");
    expect(out).toContain("  signup: Signup,");
  });
  it("flags: key union, variant keys and value types from each variant's JSON value", () => {
    const flags = flagDefs([
      {
        key: "dark",
        defaultVariant: "control",
        variants: [
          { key: "control", weight: 1, value: false },
          { key: "on", weight: 1, value: true },
        ],
      },
      {
        key: "cta-text",
        default_variant: "a",
        variants: [
          { key: "a", weight: 1 },
          { key: "b", weight: 1, value: { size: 2, tags: ["x"] } },
        ],
      },
    ]);
    expect(
      emitFlags(flags),
    ).toBe(`// Generated from the Bivrotha tracking plan. Do not edit; re-run \`bivrotha generate\`.

export type FlagKey = "cta-text" | "dark";

export interface Flags {
  "cta-text": { variant: "a" | "b"; value: "a" | { size: number; tags: Array<string> } };
  dark: { variant: "control" | "on"; value: boolean };
}

declare module "@bivrotha/sdk" {
  interface Register {
    flags: Flags;
  }
}
`);
    // a config file's flags block names the key `name`; no flags is an empty union
    expect(flagDefs([{ name: "beta", default_variant: "off" }])).toEqual([
      { key: "beta", variants: [], defaultVariant: "off" },
    ]);
    expect(emitFlags([], [])).toContain("export type FlagKey = never;");
  });
});
