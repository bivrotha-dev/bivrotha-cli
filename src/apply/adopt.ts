import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { adapter, type Item, type Kind } from "./kinds.ts";
import { itemKey, type Loaded, SECRET_FIELDS } from "./load.ts";
import type { Change } from "./plan.ts";
import { patchJson, patchYaml } from "./yaml.ts";

/**
 * `--on-drift adopt --write` (DX-72): the live value of every field someone edited outside the config
 * is written into the file it came from, so the file and the workspace agree again. The base file is
 * patched; when the value in force came from an overlay (`environments.<env>` or a sibling
 * `<file>.<env>.yaml`) or from an included file, that file is.
 */

export interface Adopted {
  kind: string;
  name: string;
  field: string;
  /** The file written, as shown to the user. */
  file: string;
}
export interface Skipped {
  kind: string;
  name: string;
  field: string;
  reason: string;
}
export interface AdoptResult {
  adopted: Adopted[];
  /** Fields that could not be written, with the reason. */
  skipped: Skipped[];
  /** Items deleted outside the config: left in the file. */
  notAdopted: { kind: string; name: string; reason: string }[];
  /** Files changed. */
  files: string[];
}

const DIGEST = /(^|[^0-9a-f])[0-9a-f]{64}([^0-9a-f]|$)/;

/** Writes a file through a temporary file and a rename, so a crash never leaves half a config. */
export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const safeKey = (kind: Kind, it: Record<string, unknown>): string | undefined => {
  try {
    return itemKey(kind, it);
  } catch {
    return undefined;
  }
};

/**
 * Patches the files of `loaded` with the live values of `drifted` changes. `display` names a file for
 * messages. Pure apart from reading and writing those files.
 */
export function adoptWrite(
  drifted: Change[],
  loaded: Loaded,
  display: (abs: string) => string,
): AdoptResult {
  const res: AdoptResult = { adopted: [], skipped: [], notAdopted: [], files: [] };
  const texts = new Map<string, string>();
  const original = new Map<string, string>();
  const text = (f: string) => {
    if (!texts.has(f)) {
      const t = readFileSync(f, "utf8");
      texts.set(f, t);
      original.set(f, t);
    }
    return texts.get(f) as string;
  };
  for (const c of drifted) {
    if (c.op === "create") {
      res.notAdopted.push({
        kind: c.kind,
        name: c.name,
        reason: `${c.kind}/${c.name} was deleted outside config (remove it from the file or re-apply)`,
      });
      continue;
    }
    if (!c.desired || !c.live) continue;
    const a = adapter(c.kind);
    const d = c.desired as Item;
    const keys = new Set(
      [safeKey(c.kind, d), safeKey(c.kind, { ...d, propertyId: undefined })].filter(
        (k): k is string => k !== undefined,
      ),
    );
    const match = (it: Record<string, unknown>) => {
      const k = safeKey(c.kind, it);
      return k !== undefined && keys.has(k);
    };
    // fields to write, grouped by the place that holds their value
    const groups = new Map<
      string,
      { file: string; under: string[]; fields: Record<string, unknown> }
    >();
    for (const field of Object.keys(c.fields ?? {})) {
      const value = c.live[field];
      const skip = (reason: string) =>
        res.skipped.push({ kind: c.kind, name: c.name, field, reason });
      if (SECRET_FIELDS.test(field)) {
        skip("secret field: values are never written to a file");
        continue;
      }
      if (DIGEST.test(JSON.stringify(value ?? null))) {
        skip("the API returns a digest, not the value");
        continue;
      }
      const at = loaded.locate(c.kind, d, field);
      if (!at) {
        skip("not written in any file (set by a default)");
        continue;
      }
      const id = `${at.file}\u0000${at.under.join("/")}`;
      const g = groups.get(id) ?? { file: at.file, under: at.under, fields: {} };
      g.fields[field] = value;
      groups.set(id, g);
    }
    for (const g of groups.values()) {
      const json = g.file.endsWith(".json");
      const patch = json ? patchJson : patchYaml;
      const r = patch(text(g.file), c.kind, match, g.fields, {
        under: g.under,
        writeOnly: a.writeOnly ?? [],
      });
      texts.set(g.file, r.text);
      for (const field of Object.keys(g.fields)) {
        if (!r.matched)
          res.skipped.push({
            kind: c.kind,
            name: c.name,
            field,
            reason: `item not found in ${display(g.file)}`,
          });
        else if (r.skipped.includes(field))
          res.skipped.push({
            kind: c.kind,
            name: c.name,
            field,
            reason: r.reasons[field] ?? "skipped",
          });
        else res.adopted.push({ kind: c.kind, name: c.name, field, file: display(g.file) });
      }
    }
  }
  for (const [f, t] of texts)
    if (t !== original.get(f)) {
      writeAtomic(f, t);
      res.files.push(f);
    }
  return res;
}

/** `adopted 3 field(s) in bivrotha.yaml: recommendationSlots/a.limit, ...`, one line per file. */
export function formatAdopted(r: AdoptResult): string {
  const by = new Map<string, string[]>();
  for (const x of r.adopted)
    by.set(x.file, [...(by.get(x.file) ?? []), `${x.kind}/${x.name}.${x.field}`]);
  return [...by]
    .map(([f, xs]) => `adopted ${xs.length} field(s) in ${f}: ${xs.join(", ")}\n`)
    .join("");
}

/** Display name of a file: the root as the user typed it, others relative to the root's directory. */
export function displayer(root: string): (abs: string) => string {
  const rootAbs = resolve(root);
  return (abs) => (abs === rootAbs ? root : relative(dirname(rootAbs), abs).split("\\").join("/"));
}
