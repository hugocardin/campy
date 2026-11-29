import { authorizeCronRequest } from "@/lib/cron-auth";
import { DbErrorCode } from "@/lib/errors";
import type { CancelExpiredHoldsResult } from "@/lib/bookings/cancel-expired-holds-run";
import { CANCEL_EXPIRED_HOLDS_LIMIT } from "@/lib/bookings/hold";

export type HoldCronSweepFn = (opts?: {
  limit?: number;
}) => Promise<CancelExpiredHoldsResult>;

export type HoldCronErrorMapper = (error: unknown) => {
  errorCode?: string;
  details?: Record<string, unknown>;
};

export type HoldCronDeps = {
  /**
   * Test-only override. Production route must omit this so the real
   * `authorizeCronRequest` (Bearer `CRON_SECRET`) runs.
   */
  authorize?: (request: Request) => boolean;
  sweep: HoldCronSweepFn;
  mapRpcError?: HoldCronErrorMapper;
  mapUnexpected?: HoldCronErrorMapper;
  limit?: number;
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
 * Cron HTTP contract for expired pending-hold cancellation (#82).
 * Injectable deps keep the route unit-testable without `server-only` / Supabase.
 */
export async function handleBookingHoldCron(
  request: Request,
  deps: HoldCronDeps,
): Promise<Response> {
  const authorize = deps.authorize ?? ((req) => authorizeCronRequest(req));
  if (!authorize(request)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }

  const limit = deps.limit ?? CANCEL_EXPIRED_HOLDS_LIMIT;

  try {
    const result = await deps.sweep({ limit });

    if (result.kind === "rpc_error") {
      const mapped = deps.mapRpcError?.(result.error) ?? {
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

    return jsonResponse(
      {
        ok: true,
        cancelled: result.cancelled,
        limit: result.limit,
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
