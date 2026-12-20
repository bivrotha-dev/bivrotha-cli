import { appendFileSync, chmodSync } from "node:fs";
import { type Api, call } from "./client.ts";
import type { Item } from "./kinds.ts";

/**
 * Key rotation policy of the `keys` kind (DX-67). The file says `rotateEveryDays` and
 * `rotateOverlapHours` (default 24) per key; the plan lists the keys that are past it and
 * `apply --rotate-due --secrets-out <file>` rotates them. The secrets of the new keys are written
 * to the file (mode 0600), never to the plan or the log.
 */

export interface Due {
  /** Key name, as the file and the plan call it. */
  name: string;
  /** The live key to rotate. */
  id: string;
  ageDays: number;
  everyDays: number;
  overlapHours: number;
}

const DAY = 86_400_000;
export const DEFAULT_OVERLAP_HOURS = 24;

/**
 * The keys of the file whose live key is older than `rotateEveryDays`. Age counts from the live key's
 * `createdAt`, which a rotation resets (the new key carries the name on). A key the file names but
 * the org does not have is not due: the apply refuses to create it.
 */
export function dueRotations(
  desired: Item[] | undefined,
  live: Item[] | undefined,
  now = Date.now(),
): Due[] {
  const out: Due[] = [];
  for (const d of desired ?? []) {
    const every = d.rotateEveryDays;
    if (typeof every !== "number" || !(every > 0)) continue;
    const l = (live ?? []).find((x) => x.name === d.name);
    const born = Date.parse(String(l?.createdAt));
    if (!l || Number.isNaN(born)) continue;
    const age = (now - born) / DAY;
    if (age > every)
      out.push({
        name: d.name,
        id: String(l.id),
        ageDays: Math.floor(age),
        everyDays: every,
        overlapHours:
          typeof d.rotateOverlapHours === "number" ? d.rotateOverlapHours : DEFAULT_OVERLAP_HOURS,
      });
  }
  return out;
}

/** `! keys/ci rotation due (age 97d > 90d)`, one line per key. */
export const formatDue = (due: Due[]): string =>
  due.map((k) => `! keys/${k.name} rotation due (age ${k.ageDays}d > ${k.everyDays}d)`).join("\n");

/** The environment-variable name of a key's secret: `ci-deploy` -> `CI_DEPLOY`. */
export const secretName = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "KEY";

export interface Rotated {
  name: string;
  /** The key that was replaced and the one that replaces it. */
  from: string;
  to: string;
}

/**
 * Rotates each due key (`POST /keys/{id}/rotate?overlapHours=`) and hands each `NAME=secret` line to
 * `out`: the file `--secrets-out` names, created 0600 and appended to, or the caller's stdout for
 * `-`. Stops at the first failure; the keys rotated before it keep their new secrets in the file.
 */
export async function rotateDue(
  api: Api,
  due: Due[],
  out: { file: string } | { write(line: string): void },
): Promise<Rotated[]> {
  const done: Rotated[] = [];
  for (const k of due) {
    const r = (await call(
      api,
      "POST",
      `keys/${encodeURIComponent(k.id)}/rotate?overlapHours=${encodeURIComponent(String(k.overlapHours))}`,
    )) as { id?: string; secret?: string } | null;
    if (!r?.secret) throw new Error(`keys/${k.name}: the rotation answered no secret`);
    const line = `${secretName(k.name)}=${r.secret}\n`;
    if ("file" in out) {
      appendFileSync(out.file, line, { mode: 0o600 });
      chmodSync(out.file, 0o600); // a file that already existed keeps its old mode otherwise
    } else out.write(line);
    done.push({ name: k.name, from: k.id, to: String(r.id) });
  }
  return done;
}
