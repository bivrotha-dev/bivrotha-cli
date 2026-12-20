import type { Approval } from "./client.ts";

/** OP-29: the command-line side of approval expiry, quorum and the emergency path. */

/**
 * `--expires-in 48h`, `--expires-in 3d` or `--expires-in 12` (hours): whole hours from 1 to 720
 * (30 days), which is what POST /config/approvals takes as `expiresInHours`.
 */
export function expiresInHours(text: string): number {
  const m = /^(\d{1,4})\s*([hd]?)$/i.exec(text.trim());
  const hours = m ? Number(m[1]) * (m[2]?.toLowerCase() === "d" ? 24 : 1) : Number.NaN;
  if (!Number.isInteger(hours) || hours < 1 || hours > 720)
    throw new Error(`--expires-in ${text}: expected 1 to 720 hours, as 48h, 3d or 12`);
  return hours;
}

/**
 * `--emergency --reason <why>`: the reason sent as x-config-reason. A header cannot carry more than
 * printable ASCII, and the server takes 1 to 500 characters.
 */
export function emergencyFrom(
  args: string[],
  reason: string | undefined,
): { reason: string } | undefined {
  if (!args.includes("--emergency")) {
    if (reason !== undefined) throw new Error("--reason belongs to apply --emergency");
    return undefined;
  }
  if (reason === undefined || !reason.trim())
    throw new Error(
      "--emergency needs --reason <why>: it is recorded and another approver reviews it",
    );
  const r = reason.trim();
  if (r.length > 500 || !/^[\x20-\x7e]+$/.test(r))
    throw new Error("--reason: 1 to 500 printable ASCII characters");
  return { reason: r };
}

/** One line on a request for the terminal: status, approvals so far, expiry and the emergency review. */
export function approvalDetail(a: Approval): string {
  const parts = [`Approval ${a.status}: ${a.id}`];
  if (a.requiredApprovals && a.requiredApprovals > 1)
    parts.push(`${a.approvals ?? 0} of ${a.requiredApprovals} approvals`);
  if (a.expiresAt && (a.status === "pending" || a.status === "approved"))
    parts.push(`expires ${a.expiresAt}`);
  if (a.emergency) parts.push(`emergency, review due ${a.reviewDueAt ?? "soon"}`);
  return parts.join(", ");
}

/** What the request reached: "2 emailed, 1 webhook queued", or "" when nothing is known. */
export function notifiedLine(a: Approval): string {
  const n = a.notified;
  return n ? `${n.emails} emailed, ${n.webhooks} webhook${n.webhooks === 1 ? "" : "s"} queued` : "";
}
