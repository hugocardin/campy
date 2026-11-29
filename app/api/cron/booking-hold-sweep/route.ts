import { executeCancelExpiredBookingHolds } from "@/lib/bookings/cancel-expired-holds-run";
import { handleBookingHoldCron } from "@/lib/bookings/hold-cron-handler";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import type { PostgrestError } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const maxDuration = 30;

async function handleCron(request: Request): Promise<Response> {
  return handleBookingHoldCron(request, {
    sweep: executeCancelExpiredBookingHolds,
    mapRpcError: (error) => {
      const mapped = mapPostgrestError(error as PostgrestError);
      return mapped.success
        ? {}
        : { errorCode: mapped.errorCode, details: mapped.details };
    },
    mapUnexpected: (err) => {
      const mapped = handleUnexpectedError(err);
      return mapped.success
        ? {}
        : { errorCode: mapped.errorCode, details: mapped.details };
    },
  });
}

/**
 * Vercel Cron only sends GET, so GET is intentionally state-changing here.
 * Bearer `CRON_SECRET` is required; crawlers/prefetch without it get 401.
 * Prefer POST for manual / pg_net / Actions smoke.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCron(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCron(request);
}
