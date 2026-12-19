import { readFileSync, writeFileSync } from "node:fs";
import { type Args, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { DEFAULT_CATALOG_MAP, formatReport, importSegment } from "../import/segment.ts";
import { importVendor, VENDORS, type Vendor } from "../import/vendors.ts";
import type { Env } from "./env.ts";
import { writeSchemas } from "./schema.ts";

function importCmd(a: Args, e: Env): number {
  const vendor = need(a, 1, `bivrotha import ${VENDORS.join("|")} <file>`);
  const file = need(a, 2, `bivrotha import ${vendor} <file>`);
  const text = readFileSync(file, "utf8");
  // A Segment workspace export (sources, destinations) becomes config as code; Segment tracking plans go through `schema import`.
  if (vendor === "segment") {
    const map = { ...DEFAULT_CATALOG_MAP };
    for (const m of a.all.get("--map") ?? []) {
      const [k, v] = m.split("=");
      if (k && v) map[k] = v;
    }
    const r = importSegment(JSON.parse(text), map);
    e.io.out(formatReport(r));
    const out = str(a, "--out");
    if (out) writeFileSync(out, `${JSON.stringify(r.config, null, 2)}\n`);
    return EXIT.OK;
  }
  if (!(VENDORS as readonly string[]).includes(vendor))
    throw usage(`bivrotha import ${VENDORS.join("|")} <file>`);
  const out = str(a, "--out");
  if (!out) throw usage(`bivrotha import ${vendor} <file> --out <schema-dir>`);
  return writeSchemas(e, importVendor(vendor as Vendor, text), out);
}

export const command: Command = { names: ["import"], run: (e) => importCmd(e.args, e) };
