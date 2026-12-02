import { authorizeCronRequest } from "@/lib/cron-auth";
import { DbErrorCode } from "@/lib/errors";
import type { ConfirmationEmailRetryResult } from "@/lib/bookings/confirmation-email-retry-run";
import {
  CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  CONFIRMATION_EMAIL_RECENCY_DAYS,
  CONFIRMATION_EMAIL_SWEEP_LIMIT,
} from "@/lib/bookings/confirmation-email-retry";

export type ConfirmationEmailRetryCronSweepFn = (opts?: {
  limit?: number;
  recencyDays?: number;
}) => Promise<ConfirmationEmailRetryResult>;

export type ConfirmationEmailRetryCronErrorMapper = (error: unknown) => {
  errorCode?: string;
  details?: Record<string, unknown>;
};

export type ConfirmationEmailRetryCronDeps = {
  /**
   * Test-only override. Production route must omit this so the real
   * `authorizeCronRequest` (Bearer `CRON_SECRET`) runs.
   */
  authorize?: (request: Request) => boolean;
  sweep: ConfirmationEmailRetryCronSweepFn;
  mapQueryError?: ConfirmationEmailRetryCronErrorMapper;
  mapUnexpected?: ConfirmationEmailRetryCronErrorMapper;
  limit?: number;
  recencyDays?: number;
};

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/**
 * Cron HTTP contract for #93 confirmation-email retry.
 * Soft-fail Resend gaps: kind=success with softFailed > 0 still returns 200.
 */
export async function handleConfirmationEmailRetryCron(
  request: Request,
  deps: ConfirmationEmailRetryCronDeps,
): Promise<Response> {
  const authorize = deps.authorize ?? ((req) => authorizeCronRequest(req));
  if (!authorize(request)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }

  const limit = deps.limit ?? CONFIRMATION_EMAIL_SWEEP_LIMIT;
  const recencyDays = deps.recencyDays ?? CONFIRMATION_EMAIL_RECENCY_DAYS;

  try {
    const result = await deps.sweep({ limit, recencyDays });

    if (result.kind === "query_error") {
      const mapped = deps.mapQueryError?.(result.error) ?? {
        errorCode: DbErrorCode.DB_UNHANDLED_DATABASE_ERROR,
      };
      return jsonResponse(
        {
          ok: false,
          errorCode: mapped.errorCode,
          details: mapped.details,
        },
        502,
      );
    }

    const hardFailures = result.results.filter((r) => !r.ok && !r.soft);
    if (hardFailures.length > 0) {
      console.info("[bookings] confirmation email sweep hard failures", {
        failed: hardFailures.map((r) => ({
          bookingId: r.bookingId,
          error: r.error ?? "unknown",
        })),
      });
    }

    // Always 200 on a completed sweep — including soft Resend misses (D9).
    // Hard per-row failures are reported in the body for ops, not as HTTP 5xx.
    return jsonResponse(
      {
        ok: true,
        scanned: result.scanned,
        selected: result.selected,
        sent: result.sent,
        skipped: result.skipped,
        softFailed: result.softFailed,
        failed: result.failed,
        capped: result.capped,
        deferred: result.deferred,
        limit: result.limit,
        recencyDays: result.recencyDays,
        maxAttempts: result.maxAttempts ?? CONFIRMATION_EMAIL_MAX_ATTEMPTS,
      },
      200,
    );
  } catch (err) {
    const mapped = deps.mapUnexpected?.(err) ?? {
      errorCode: DbErrorCode.DB_UNHANDLED_DATABASE_ERROR,
    };
    return jsonResponse(
      {
        ok: false,
        errorCode: mapped.errorCode,
        details: mapped.details,
      },
      500,
    );
  }
}
