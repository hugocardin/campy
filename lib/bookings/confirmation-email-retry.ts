/**
 * #93: confirmation-email retry sweeper policy (pure helpers).
 * Cron re-invokes send-booking-confirmation for confirmed rows missing sent_at.
 *
 * Effective cadence note: Vercel Cron is daily (`vercel.json`). Backoff /
 * 1h soft-poll constants matter for manual Actions runs or a future hourly
 * trigger (e.g. with D9); they do not change the daily primary schedule.
 */

/** Stop retrying after this many counted failures. */
export const CONFIRMATION_EMAIL_MAX_ATTEMPTS = 8;

/**
 * Only retry bookings whose `updated_at` (confirm-time proxy from RPCs; no
 * generic updated_at trigger) falls inside this window. Also require
 * `check_out >= today` so we do not email after the stay has ended.
 */
export const CONFIRMATION_EMAIL_RECENCY_DAYS = 14;

/** Max rows claimed/invoked per cron run. */
export const CONFIRMATION_EMAIL_SWEEP_LIMIT = 40;

/**
 * Stop starting new invokes after this wall-clock budget so the route can
 * return JSON before `maxDuration` kills it.
 */
export const CONFIRMATION_EMAIL_SWEEP_DEADLINE_MS = 45_000;

/** Match Edge Function claim stale window (5 minutes). */
export const CONFIRMATION_EMAIL_CLAIM_STALE_MS = 5 * 60 * 1000;

/**
 * Soft poll while Resend secrets are missing (D9) — do not burn attempts.
 * With daily cron this is a floor for manual / more frequent runs.
 */
export const CONFIRMATION_EMAIL_RESEND_MISSING_RETRY_MS = 60 * 60 * 1000;

/** Base backoff between counted failures (doubles per attempt, capped). */
export const CONFIRMATION_EMAIL_RETRY_BASE_MS = 15 * 60 * 1000;

export const CONFIRMATION_EMAIL_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** Errors that should not burn the attempt budget. */
export const CONFIRMATION_EMAIL_SOFT_ERRORS = new Set([
  "resend_not_configured",
  "claim_in_progress",
]);

/**
 * Terminal skips — stop retrying without waiting for the attempt cap.
 * Do **not** include `resend_idempotency_conflict`: the Edge Function sets
 * `retryable: true` for concurrent_idempotent_requests and `false` for
 * invalid_idempotent_request — respect `outcome.retryable` instead.
 */
export const CONFIRMATION_EMAIL_TERMINAL_ERRORS = new Set([
  "no_email",
  "email_pref_opt_out",
  "not_confirmed",
  "not_found",
]);

export type ConfirmationEmailRetryCandidate = {
  id: string;
  updated_at: string | null;
  check_out: string | null;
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

export type ConfirmationEmailOutcomeMode =
  | "success"
  | "soft"
  | "counted"
  | "terminal";

export type ConfirmationEmailPersistPatch = {
  confirmation_email_last_attempt_at: string;
  confirmation_email_last_error: string | null;
  /** Absolute count for terminal; counted mode is handled atomically in SQL. */
  confirmation_email_attempt_count?: number;
  /** When true, persist must not require `sent_at IS NULL` (success clear). */
  allowWhenSent?: boolean;
  /** Prefer SQL atomic +1 instead of writing attempt_count from the app. */
  atomicIncrement?: boolean;
};

function parseIsoMs(value: string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function utcDateStringFromMs(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Half-open stay still open when check_out (exclusive morning) is today or later. */
export function isConfirmationEmailStayOpen(
  checkOut: string | null | undefined,
  nowMs: number,
): boolean {
  if (checkOut == null || checkOut === "") return false;
  return checkOut.slice(0, 10) >= utcDateStringFromMs(nowMs);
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

export function confirmationEmailErrorName(
  outcome: ConfirmationEmailOutcomeInput,
): string {
  if (outcome.ok && outcome.skipped === "no_email") return "no_email";
  if (outcome.ok && outcome.skipped === "email_pref_opt_out") {
    return "email_pref_opt_out";
  }
  if (
    typeof outcome.error === "string" &&
    outcome.error.trim()
  ) {
    return outcome.error.trim();
  }
  return "unknown";
}

export function resolveConfirmationEmailOutcomeMode(
  outcome: ConfirmationEmailOutcomeInput,
): ConfirmationEmailOutcomeMode {
  if (outcome.ok) {
    if (
      outcome.skipped === "no_email" ||
      outcome.skipped === "email_pref_opt_out"
    ) {
      return "terminal";
    }
    return "success";
  }

  const errorName = confirmationEmailErrorName(outcome);
  if (CONFIRMATION_EMAIL_SOFT_ERRORS.has(errorName)) return "soft";
  if (
    CONFIRMATION_EMAIL_TERMINAL_ERRORS.has(errorName) ||
    outcome.retryable === false
  ) {
    return "terminal";
  }
  return "counted";
}

/**
 * Build a local patch description for tests / docs. Production persist uses
 * `record_confirmation_email_outcome` (atomic counted increment).
 */
export function buildConfirmationEmailPersistPatch(
  outcome: ConfirmationEmailOutcomeInput,
  nowIso: string = new Date().toISOString(),
): ConfirmationEmailPersistPatch {
  const mode = resolveConfirmationEmailOutcomeMode(outcome);
  const errorName = confirmationEmailErrorName(outcome);

  if (mode === "success") {
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: null,
      allowWhenSent: true,
    };
  }

  if (mode === "soft") {
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: errorName,
    };
  }

  if (mode === "terminal") {
    return {
      confirmation_email_last_attempt_at: nowIso,
      confirmation_email_last_error: errorName,
      confirmation_email_attempt_count: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    };
  }

  return {
    confirmation_email_last_attempt_at: nowIso,
    confirmation_email_last_error: errorName,
    atomicIncrement: true,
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
        isConfirmationEmailStayOpen(row.check_out, nowMs) &&
        isConfirmationEmailDue(row, nowMs),
    )
    .sort((a, b) => {
      // Oldest attempts first (null = never attempted) to avoid starvation.
      const aAttempt = parseIsoMs(a.confirmation_email_last_attempt_at);
      const bAttempt = parseIsoMs(b.confirmation_email_last_attempt_at);
      if (aAttempt == null && bAttempt != null) return -1;
      if (aAttempt != null && bAttempt == null) return 1;
      if (aAttempt != null && bAttempt != null && aAttempt !== bAttempt) {
        return aAttempt - bAttempt;
      }
      const aMs = parseIsoMs(a.updated_at) ?? 0;
      const bMs = parseIsoMs(b.updated_at) ?? 0;
      return bMs - aMs;
    })
    .slice(0, Math.max(0, limit));
}
