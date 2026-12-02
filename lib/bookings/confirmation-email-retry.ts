/**
 * #93: confirmation-email retry sweeper policy (pure helpers).
 * Cron re-invokes send-booking-confirmation for confirmed rows missing sent_at.
 */

/** Stop retrying after this many counted failures. */
export const CONFIRMATION_EMAIL_MAX_ATTEMPTS = 8;

/**
 * Only retry bookings whose `updated_at` (confirm-time proxy) falls inside
 * this window. Older unsent rows stay visible via last_error for ops.
 */
export const CONFIRMATION_EMAIL_RECENCY_DAYS = 14;

/** Max rows claimed/invoked per cron run. */
export const CONFIRMATION_EMAIL_SWEEP_LIMIT = 40;

/** Match Edge Function claim stale window (5 minutes). */
export const CONFIRMATION_EMAIL_CLAIM_STALE_MS = 5 * 60 * 1000;

/** Soft poll while Resend secrets are missing (D9) — do not burn attempts. */
export const CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS = 60 * 60 * 1000;

/** Base backoff between counted failures (doubles per attempt, capped). */
export const CONFIRMATION_EMAIL_RETRY_BASE_MS = 15 * 60 * 1000;

export const CONFIRMATION_EMAIL_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** Errors that should not burn the attempt budget. */
export const CONFIRMATION_EMAIL_SOFT_ERRORS = new Set([
  "resend_not_configured",
  "claim_in_progress",
]);

/** Terminal skips — stop retrying without waiting for the attempt cap. */
export const CONFIRMATION_EMAIL_TERMINAL_ERRORS = new Set([
  "no_email",
  "not_confirmed",
  "not_found",
  "resend_idempotency_conflict",
]);

export type ConfirmationEmailRetryCandidate = {
  id: string;
  updated_at: string | null;
  confirmation_email_attempt_count: number;
  confirmation_email_last_error: string | null;
  confirmation_email_last_attempt_at: string | null;
  confirmation_email_claimed_at: string | null;
  confirmation_locale: string | null;
};

export type ConfirmationEmailOutcomeInput = {
  ok: boolean;
  error?: string;
  skipped?: string;
  retryable?: boolean;
};

export type ConfirmationEmailPersistPatch = {
  confirmation_email_last_attempt_at: string;
  confirmation_email_last_error: string | null;
  confirmation_email_attempt_count?: number;
};

function parseIsoMs(value: string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function confirmationEmailRetryDelayMs(attemptCount: number): number {
  const safe = Math.max(0, Math.floor(attemptCount));
  const delay = CONFIRMATION_EMAIL_RETRY_BASE_MS * 2 ** Math.min(safe, 8);
  return Math.min(delay, CONFIRMATION_EMAIL_RETRY_MAX_MS);
}

export function isConfirmationEmailClaimFresh(
  claimedAt: string | null | undefined,
  nowMs: number,
  staleMs: number = CONFIRMATION_EMAIL_CLAIM_STALE_MS,
): boolean {
  const claimedMs = parseIsoMs(claimedAt);
  if (claimedMs == null) return false;
  return nowMs - claimedMs < staleMs;
}

export function isConfirmationEmailDue(
  candidate: Pick<
    ConfirmationEmailRetryCandidate,
    | "confirmation_email_attempt_count"
    | "confirmation_email_last_error"
    | "confirmation_email_last_attempt_at"
    | "confirmation_email_claimed_at"
  >,
  nowMs: number,
): boolean {
  if (
    candidate.confirmation_email_attempt_count >= CONFIRMATION_EMAIL_MAX_ATTEMPTS
  ) {
    return false;
  }

  const lastError = candidate.confirmation_email_last_error;
  if (lastError && CONFIRMATION_EMAIL_TERMINAL_ERRORS.has(lastError)) {
    return false;
  }

  if (
    isConfirmationEmailClaimFresh(
      candidate.confirmation_email_claimed_at,
      nowMs,
    )
  ) {
    return false;
  }

  const lastAttemptMs = parseIsoMs(
    candidate.confirmation_email_last_attempt_at,
  );
  if (lastAttemptMs == null) return true;

  const waitMs =
    lastError === "resend_not_configured"
      ? CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS
      : confirmationEmailRetryDelayMs(
          candidate.confirmation_email_attempt_count,
        );

  return nowMs - lastAttemptMs >= waitMs;
}

export function isWithinConfirmationEmailRecency(
  updatedAt: string | null | undefined,
  nowMs: number,
  recencyDays: number = CONFIRMATION_EMAIL_RECENCY_DAYS,
): boolean {
  const updatedMs = parseIsoMs(updatedAt);
  if (updatedMs == null) return false;
  return nowMs - updatedMs <= recencyDays * 24 * 60 * 60 * 1000;
}

/**
 * Build the row patch after an invoke. Returns null when nothing should change
 * (e.g. already_sent with no prior error).
 */
export function buildConfirmationEmailPersistPatch(
  currentAttemptCount: number,
  outcome: ConfirmationEmailOutcomeInput,
  nowIso: string = new Date().toISOString(),
): ConfirmationEmailPersistPatch | null {
  if (outcome.ok) {
    if (outcome.skipped === "already_sent") {
      return {
        confirmation_email_last_attempt_at: nowIso,
        confirmation_email_last_error: null,
      };
    }
    if (outcome.skipped === "no_email") {
      return {
        confirmation_email_last_attempt_at: nowIso,
        confirmation_email_last_error: "no_email",
        confirmation_email_attempt_count: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
      };
    }
    // Successful send (Edge Function stamps sent_at).
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: null,
    };
  }

  const errorName =
    typeof outcome.error === "string" && outcome.error.trim()
      ? outcome.error.trim()
      : "unknown";

  if (CONFIRMATION_EMAIL_SOFT_ERRORS.has(errorName)) {
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: errorName,
      // Do not burn the attempt budget (D9 missing Resend / in-flight claim).
    };
  }

  if (
    CONFIRMATION_EMAIL_TERMINAL_ERRORS.has(errorName) ||
    outcome.retryable === false
  ) {
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: errorName,
      confirmation_email_attempt_count: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    };
  }

  const nextCount = Math.min(
    currentAttemptCount + 1,
    CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  );
  return {
    confirmation_email_last_attempt_at: nowIso,
    confirmation_email_last_error: errorName,
    confirmation_email_attempt_count: nextCount,
  };
}

export function selectConfirmationEmailRetryCandidates(
  rows: ConfirmationEmailRetryCandidate[],
  opts?: {
    nowMs?: number;
    limit?: number;
    recencyDays?: number;
  },
): ConfirmationEmailRetryCandidate[] {
  const nowMs = opts?.nowMs ?? Date.now();
  const limit = opts?.limit ?? CONFIRMATION_EMAIL_SWEEP_LIMIT;
  const recencyDays = opts?.recencyDays ?? CONFIRMATION_EMAIL_RECENCY_DAYS;

  return rows
    .filter(
      (row) =>
        isWithinConfirmationEmailRecency(row.updated_at, nowMs, recencyDays) &&
        isConfirmationEmailDue(row, nowMs),
    )
    .sort((a, b) => {
      const aMs = parseIsoMs(a.updated_at) ?? 0;
      const bMs = parseIsoMs(b.updated_at) ?? 0;
      return bMs - aMs;
    })
    .slice(0, Math.max(0, limit));
}
