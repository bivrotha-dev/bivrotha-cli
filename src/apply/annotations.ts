import { dirname, join } from "node:path";
import type { Annotation } from "../output.ts";
import { adapter, type Item } from "./kinds.ts";
import type { Loaded } from "./load.ts";
import type { Change } from "./plan.ts";
import type { Problem } from "./validate.ts";

/**
 * Annotations for CI logs (`--format github`), built from the checks the commands already make.
 * A path is shown the way a repository sees it: the root file's directory plus the part's name.
 */

const slashes = (p: string) => p.split("\\").join("/");
const under = (root: string, rel: string) => slashes(join(dirname(root), rel));

/** `config validate` problems: errors on the line and column the YAML parser recorded. */
export function problemAnnotations(problems: readonly Problem[], root: string): Annotation[] {
  return problems.map((p) => ({
    level: "error",
    message: p.path ? `${p.path}: ${p.message}` : p.message,
    file: under(root, p.file),
    line: p.line,
    col: p.col,
    title: p.rule,
  }));
}

/**
 * Plan changes: a delete or an edit made outside config is a warning, a create or update a
 * notice. Each sits on the line where its item starts in the file that defines it; a delete has no
 * item in any file, so it names the root file.
 */
export function planAnnotations(
  changes: readonly Change[],
  loaded: Loaded,
  root: string,
): Annotation[] {
  return changes.map((c) => {
    const fields = Object.keys(c.fields ?? {});
    const note = [
      `${c.op} ${c.kind}/${c.name}`,
      fields.length ? `(${fields.join(", ")})` : "",
      c.drift ? "edited outside config" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const level = c.op === "delete" || c.drift ? "warning" : "notice";
    const where = locate(c, loaded);
    return {
      level,
      message: note,
      file: where ? under(root, where.file) : slashes(root),
      ...(where ? { line: where.line, col: where.col } : {}),
      title: `plan ${c.op}`,
    };
  });
}

function locate(
  c: Change,
  loaded: Loaded,
): { file: string; line: number; col: number } | undefined {
  const d = c.desired;
  if (!d) return undefined;
  const a = adapter(c.kind);
  for (const i of [d, { ...d, propertyId: undefined } as Item]) {
    const hit = loaded.locs.get(`${c.kind}/${a.key(i)}`);
    if (!hit) continue;
    const listed = Array.isArray(hit.part.value[c.kind]);
    const at = hit.part.doc.at(listed ? [c.kind, hit.index] : [c.kind]);
    return { file: hit.part.rel, line: at?.line ?? 1, col: at?.col ?? 1 };
  }
  return undefined;
}
