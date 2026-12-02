import { executeConfirmationEmailRetrySweep } from "@/lib/bookings/confirmation-email-retry-run";
import { handleConfirmationEmailRetryCron } from "@/lib/bookings/confirmation-email-retry-cron-handler";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import type { PostgrestError } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const maxDuration = 60;

async function handleCron(request: Request): Promise<Response> {
  return handleConfirmationEmailRetryCron(request, {
    sweep: executeConfirmationEmailRetrySweep,
    mapQueryError: (error) => {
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
 * Prefer POST for manual / Actions smoke.
 *
 * Soft-fail: missing Resend (D9) yields HTTP 200 with softFailed counts —
 * this route must not require RESEND_* secrets.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCron(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCron(request);
}
