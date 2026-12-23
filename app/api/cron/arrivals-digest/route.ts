import { handleArrivalsDigestCron } from "@/lib/bookings/arrivals-digest-cron-handler";
import { executeArrivalsDigestSweep } from "@/lib/bookings/arrivals-digest-run";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";

export const runtime = "nodejs";
export const maxDuration = 60;

async function handleCron(request: Request): Promise<Response> {
  return handleArrivalsDigestCron(request, {
    sweep: executeArrivalsDigestSweep,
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
 * Bearer `CRON_SECRET` is required.
 *
 * Soft-fail: missing Resend or mail errors yield HTTP 200 with softFailed.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCron(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCron(request);
}
