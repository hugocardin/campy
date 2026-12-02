/**
 * #93 confirmation-email retry orchestration.
 * No top-level `server-only` so unit tests can inject list/send deps.
 * Production defaults lazy-load admin.
 */

import {
  CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  CONFIRMATION_EMAIL_RECENCY_DAYS,
  CONFIRMATION_EMAIL_SWEEP_DEADLINE_MS,
  CONFIRMATION_EMAIL_SWEEP_LIMIT,
  selectConfirmationEmailRetryCandidates,
  utcDateStringFromMs,
  type ConfirmationEmailRetryCandidate,
} from "@/lib/bookings/confirmation-email-retry";
import {
  requestBookingConfirmationEmail,
  type RequestBookingConfirmationEmailResult,
} from "@/lib/bookings/request-confirmation-email";
import type { PostgrestError } from "@supabase/supabase-js";

export type ConfirmationEmailRetryItemResult = {
  bookingId: string;
  ok: boolean;
  skipped?: string;
  error?: string;
  retryable?: boolean;
  soft?: boolean;
};

export type ConfirmationEmailRetrySuccess = {
  kind: "success";
  scanned: number;
  selected: number;
  sent: number;
  skipped: number;
  softFailed: number;
  failed: number;
  capped: number;
  deferred: number;
  limit: number;
  recencyDays: number;
  maxAttempts: number;
  results: ConfirmationEmailRetryItemResult[];
};

export type ConfirmationEmailRetryQueryError = {
  kind: "query_error";
  error: PostgrestError;
};

export type ConfirmationEmailRetryResult =
  | ConfirmationEmailRetrySuccess
  | ConfirmationEmailRetryQueryError;

type ListCandidatesFn = (opts: {
  limit: number;
  recencyDays: number;
  nowMs: number;
}) => Promise<
  | {
      kind: "ok";
      rows: ConfirmationEmailRetryCandidate[];
      scanned: number;
      capped: number;
    }
  | { kind: "query_error"; error: PostgrestError }
>;

type SendFn = (input: {
  bookingId: string;
  locale?: string | null;
}) => Promise<RequestBookingConfirmationEmailResult>;

const CANDIDATE_SELECT =
  "id, updated_at, check_out, confirmation_email_attempt_count, confirmation_email_last_error, confirmation_email_last_attempt_at, confirmation_email_claimed_at, confirmation_locale" as const;

function isSoftFailure(result: RequestBookingConfirmationEmailResult): boolean {
  if (result.ok) return false;
  // D9 / in-flight claim: cron stays green; attempt budget not burned.
  return (
    result.error === "resend_not_configured" ||
    result.error === "claim_in_progress"
  );
}

function mapCandidateRow(raw: unknown): ConfirmationEmailRetryCandidate {
  const row = raw as {
    id: string;
    updated_at: string | null;
    check_out: string | null;
    confirmation_email_attempt_count: number | null;
    confirmation_email_last_error: string | null;
    confirmation_email_last_attempt_at: string | null;
    confirmation_email_claimed_at: string | null;
    confirmation_locale: string | null;
  };
  return {
    id: String(row.id),
    updated_at: typeof row.updated_at === "string" ? row.updated_at : null,
    check_out: typeof row.check_out === "string" ? row.check_out : null,
    confirmation_email_attempt_count: Number(
      row.confirmation_email_attempt_count ?? 0,
    ),
    confirmation_email_last_error:
      typeof row.confirmation_email_last_error === "string"
        ? row.confirmation_email_last_error
        : null,
    confirmation_email_last_attempt_at:
      typeof row.confirmation_email_last_attempt_at === "string"
        ? row.confirmation_email_last_attempt_at
        : null,
    confirmation_email_claimed_at:
      typeof row.confirmation_email_claimed_at === "string"
        ? row.confirmation_email_claimed_at
        : null,
    confirmation_locale:
      typeof row.confirmation_locale === "string"
        ? row.confirmation_locale
        : null,
  };
}

async function defaultListCandidates(opts: {
  limit: number;
  recencyDays: number;
  nowMs: number;
}): Promise<
  | {
      kind: "ok";
      rows: ConfirmationEmailRetryCandidate[];
      scanned: number;
      capped: number;
    }
  | { kind: "query_error"; error: PostgrestError }
> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const sinceIso = new Date(
    opts.nowMs - opts.recencyDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  const today = utcDateStringFromMs(opts.nowMs);

  const { data: statusRow, error: statusError } = await admin
    .from("booking_statuses")
    .select("id")
    .eq("name", "confirmed")
    .maybeSingle();

  if (statusError) {
    return { kind: "query_error", error: statusError };
  }
  if (statusRow?.id == null) {
    return {
      kind: "ok",
      scanned: 0,
      capped: 0,
      rows: [],
    };
  }

  const fetchLimit = Math.min(opts.limit * 4, 200);

  const { data, error } = await admin
    .from("bookings")
    .select(CANDIDATE_SELECT)
    .is("confirmation_email_sent_at", null)
    .eq("status_id", statusRow.id)
    .gte("updated_at", sinceIso)
    .gte("check_out", today)
    .lt("confirmation_email_attempt_count", CONFIRMATION_EMAIL_MAX_ATTEMPTS)
    .order("confirmation_email_last_attempt_at", {
      ascending: true,
      nullsFirst: true,
    })
    .order("updated_at", { ascending: false })
    .limit(fetchLimit);

  if (error) {
    return { kind: "query_error", error };
  }

  const { count: cappedCount, error: cappedError } = await admin
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .is("confirmation_email_sent_at", null)
    .eq("status_id", statusRow.id)
    .gte("updated_at", sinceIso)
    .gte("check_out", today)
    .gte("confirmation_email_attempt_count", CONFIRMATION_EMAIL_MAX_ATTEMPTS);

  if (cappedError) {
    return { kind: "query_error", error: cappedError };
  }

  const rows = (data ?? []).map((raw) => mapCandidateRow(raw));

  return {
    kind: "ok",
    scanned: rows.length,
    capped: cappedCount ?? 0,
    rows: selectConfirmationEmailRetryCandidates(rows, {
      nowMs: opts.nowMs,
      limit: opts.limit,
      recencyDays: opts.recencyDays,
    }),
  };
}

async function defaultSend(input: {
  bookingId: string;
  locale?: string | null;
}): Promise<RequestBookingConfirmationEmailResult> {
  // Single persist path (atomic RPC) — no duplicate mapping here.
  return requestBookingConfirmationEmail({
    bookingId: input.bookingId,
    locale: input.locale,
    persistOutcome: true,
  });
}

/**
 * Re-invoke send-booking-confirmation for confirmed bookings missing sent_at.
 * Soft-fails when Resend is unset (D9): still returns kind=success with
 * softFailed counts — cron must stay green without secrets.
 */
export async function executeConfirmationEmailRetrySweep(opts?: {
  limit?: number;
  recencyDays?: number;
  nowMs?: number;
  deadlineMs?: number;
  listCandidates?: ListCandidatesFn;
  send?: SendFn;
}): Promise<ConfirmationEmailRetryResult> {
  const limit = opts?.limit ?? CONFIRMATION_EMAIL_SWEEP_LIMIT;
  const recencyDays = opts?.recencyDays ?? CONFIRMATION_EMAIL_RECENCY_DAYS;
  const nowMs = opts?.nowMs ?? Date.now();
  const deadlineMs = opts?.deadlineMs ?? CONFIRMATION_EMAIL_SWEEP_DEADLINE_MS;
  const listCandidates = opts?.listCandidates ?? defaultListCandidates;
  const send = opts?.send ?? defaultSend;
  const startedAt = Date.now();

  const listed = await listCandidates({ limit, recencyDays, nowMs });
  if (listed.kind === "query_error") {
    return { kind: "query_error", error: listed.error };
  }

  const results: ConfirmationEmailRetryItemResult[] = [];
  let sent = 0;
  let skipped = 0;
  let softFailed = 0;
  let failed = 0;
  let deferred = 0;

  for (let i = 0; i < listed.rows.length; i++) {
    if (Date.now() - startedAt >= deadlineMs) {
      deferred = listed.rows.length - i;
      break;
    }

    const row = listed.rows[i]!;
    const result = await send({
      bookingId: row.id,
      locale: row.confirmation_locale,
    });

    if (result.ok) {
      if (result.skipped) {
        skipped += 1;
        results.push({
          bookingId: row.id,
          ok: true,
          skipped: result.skipped,
        });
      } else {
        sent += 1;
        results.push({ bookingId: row.id, ok: true });
      }
      continue;
    }

    const soft = isSoftFailure(result);
    if (soft) softFailed += 1;
    else failed += 1;

    results.push({
      bookingId: row.id,
      ok: false,
      error: result.error,
      retryable: result.retryable,
      soft,
    });
  }

  return {
    kind: "success",
    scanned: listed.scanned,
    selected: listed.rows.length,
    sent,
    skipped,
    softFailed,
    failed,
    capped: listed.capped,
    deferred,
    limit,
    recencyDays,
    maxAttempts: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    results,
  };
}
