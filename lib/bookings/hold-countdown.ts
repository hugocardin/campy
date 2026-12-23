/**
 * Client-side hold remaining time. Server TTL and expiry stay on the RPC;
 * this only drives the Pay-step countdown and local expiry handling.
 */

export function holdRemainingMs(
  expiresAt: string | null | undefined,
  nowMs: number,
): number | null {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, expiresMs - nowMs);
}

export function isHoldExpired(
  expiresAt: string | null | undefined,
  nowMs: number,
): boolean {
  const remaining = holdRemainingMs(expiresAt, nowMs);
  return remaining === 0;
}

/** `mm:ss`, or `h:mm:ss` when an hour or more remains. */
export function formatHoldRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/** Warn visually when fewer than two minutes remain. */
export const HOLD_COUNTDOWN_WARNING_MS = 2 * 60 * 1000;
