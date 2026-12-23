import { authorizeCronRequest } from "@/lib/cron-auth";
import { DbErrorCode } from "@/lib/errors";
import type { ArrivalsDigestResult } from "@/lib/bookings/arrivals-digest-run";

export type ArrivalsDigestCronSweepFn = (opts?: {
  digestDate?: string;
}) => Promise<ArrivalsDigestResult>;

export type ArrivalsDigestCronDeps = {
  authorize?: (request: Request) => boolean;
  sweep: ArrivalsDigestCronSweepFn;
  mapUnexpected?: (error: unknown) => {
    errorCode?: string;
    details?: Record<string, unknown>;
  };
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
 * Cron HTTP contract for the daily arrivals digest.
 * Mail failures stay HTTP 200 with softFailed counts.
 */
export async function handleArrivalsDigestCron(
  request: Request,
  deps: ArrivalsDigestCronDeps,
): Promise<Response> {
  const authorize = deps.authorize ?? ((req) => authorizeCronRequest(req));
  if (!authorize(request)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }

  try {
    const result = await deps.sweep();
    if (result.kind === "infra_error") {
      return jsonResponse(
        {
          ok: false,
          error: result.error,
          ...(result.status != null ? { status: result.status } : {}),
        },
        500,
      );
    }
    return jsonResponse(
      {
        ok: true,
        digestDate: result.digestDate,
        parks: result.parks,
        sent: result.sent,
        skipped: result.skipped,
        failed: result.failed,
        softFailed: result.softFailed,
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
