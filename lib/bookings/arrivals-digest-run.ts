import {
  requestParkOpsEmail,
  type RequestParkOpsEmailResult,
} from "@/lib/bookings/request-park-ops-email";

export type ArrivalsDigestSuccess = {
  kind: "success";
  digestDate: string | null;
  parks: number;
  sent: number;
  skipped: number;
  failed: number;
  softFailed: number;
};

export type ArrivalsDigestInfraError = {
  kind: "infra_error";
  error: string;
  status?: number;
};

export type ArrivalsDigestResult =
  | ArrivalsDigestSuccess
  | ArrivalsDigestInfraError;

type SendDigestFn = (input: {
  digestDate?: string;
}) => Promise<RequestParkOpsEmailResult>;

function asCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Mail / Resend failures stay cron-green. Auth, config, and DB do not. */
export function isArrivalsDigestMailError(error: string): boolean {
  return (
    error === "resend_not_configured" ||
    error === "resend_failed" ||
    error === "resend_idempotency_conflict"
  );
}

/**
 * Daily arrivals digest. Soft-fails mail errors so the cron stays green.
 * Auth, misconfiguration, and database load failures return infra_error.
 * Parks with zero arrivals are skipped inside the Edge Function.
 */
export async function executeArrivalsDigestSweep(opts?: {
  digestDate?: string;
  send?: SendDigestFn;
}): Promise<ArrivalsDigestResult> {
  const send =
    opts?.send ??
    ((input) =>
      requestParkOpsEmail({
        mode: "arrivals_digest",
        digestDate: input.digestDate,
      }));

  const result = await send({ digestDate: opts?.digestDate });
  if (!result.ok) {
    if (isArrivalsDigestMailError(result.error)) {
      console.error("[bookings] arrivals digest mail soft-failed", {
        error: result.error,
      });
      return {
        kind: "success",
        digestDate: opts?.digestDate ?? null,
        parks: 0,
        sent: 0,
        skipped: 0,
        failed: 0,
        softFailed: 1,
      };
    }
    console.error("[bookings] arrivals digest infrastructure failure", {
      error: result.error,
      status: result.status,
    });
    return {
      kind: "infra_error",
      error: result.error,
      ...(result.status != null ? { status: result.status } : {}),
    };
  }

  const failed = asCount(result.failed);
  const reportedSoft = asCount(result.softFailed);
  return {
    kind: "success",
    digestDate: result.digestDate ?? opts?.digestDate ?? null,
    parks: asCount(result.parks),
    sent: asCount(result.sent),
    skipped: asCount(result.skippedCount),
    failed,
    softFailed: reportedSoft + failed,
  };
}
