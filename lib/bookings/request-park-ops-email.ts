import {
  PARK_OPS_EMAIL_FUNCTION,
  buildParkOpsEmailInvokeBody,
  type ParkOpsEmailMode,
} from "@/lib/bookings/park-ops-email";
import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

export type RequestParkOpsEmailResult =
  | {
      ok: true;
      skipped?: string;
      skippedCount?: number;
      bookingId?: string;
      digestDate?: string;
      sent?: number;
      failed?: number;
      softFailed?: number;
      parks?: number;
    }
  | {
      ok: false;
      error: string;
      status?: number;
      retryable?: boolean;
      bookingId?: string;
    };

type FunctionsInvokeResult = {
  data: unknown;
  error: { message?: string; context?: unknown; name?: string } | null;
};

export type ParkOpsEmailInvoker = (input: {
  mode: ParkOpsEmailMode;
  bookingId?: string;
  digestDate?: string;
}) => Promise<FunctionsInvokeResult>;

async function defaultInvoke(input: {
  mode: ParkOpsEmailMode;
  bookingId?: string;
  digestDate?: string;
}): Promise<FunctionsInvokeResult> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const invokeSecret =
    process.env.BOOKING_CONFIRMATION_INVOKE_SECRET?.trim() || "";
  return admin.functions.invoke(PARK_OPS_EMAIL_FUNCTION, {
    body: buildParkOpsEmailInvokeBody(input),
    headers: invokeSecret
      ? { "x-campy-booking-email-secret": invokeSecret }
      : undefined,
  });
}

function defaultRetryableForStatus(status: number | undefined): boolean {
  if (status == null) return true;
  if (status >= 500 || status === 429) return true;
  return false;
}

async function readFunctionsHttpErrorBody(error: unknown): Promise<{
  errorName: string;
  retryable: boolean;
  status?: number;
} | null> {
  if (!(error instanceof FunctionsHttpError)) return null;
  const response = error.context as Response | undefined;
  const status =
    response && typeof response.status === "number"
      ? response.status
      : undefined;
  let body: Record<string, unknown> | null = null;
  if (response && typeof response.json === "function") {
    body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
  }
  const errorName =
    typeof body?.error === "string"
      ? body.error
      : error.message || "functions_http_error";
  const retryable =
    typeof body?.retryable === "boolean"
      ? body.retryable
      : defaultRetryableForStatus(status);
  return { errorName, retryable, status };
}

function asCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Invoke park-ops notification mail. Never throws — confirm and cron must
 * keep going when mail fails.
 */
export async function requestParkOpsEmail(input: {
  mode: ParkOpsEmailMode;
  bookingId?: string;
  digestDate?: string;
  invoke?: ParkOpsEmailInvoker;
}): Promise<RequestParkOpsEmailResult> {
  const invoke = input.invoke ?? defaultInvoke;
  try {
    const { data, error } = await invoke({
      mode: input.mode,
      bookingId: input.bookingId,
      digestDate: input.digestDate,
    });

    if (error) {
      const fromHttp = await readFunctionsHttpErrorBody(error);
      if (fromHttp) {
        console.error("[bookings] park-ops email function HTTP error", {
          mode: input.mode,
          bookingId: input.bookingId,
          error: fromHttp.errorName,
          status: fromHttp.status,
        });
        return {
          ok: false,
          error: fromHttp.errorName,
          retryable: fromHttp.retryable,
          ...(fromHttp.status != null ? { status: fromHttp.status } : {}),
          ...(input.bookingId ? { bookingId: input.bookingId } : {}),
        };
      }

      const retryable =
        error instanceof FunctionsFetchError ||
        error instanceof FunctionsRelayError ||
        error.name === "FunctionsFetchError" ||
        error.name === "FunctionsRelayError";
      console.error("[bookings] park-ops email invoke error", {
        mode: input.mode,
        bookingId: input.bookingId,
        message: error.message,
        name: error.name,
      });
      return {
        ok: false,
        error: error.message ?? "invoke_failed",
        retryable,
        ...(input.bookingId ? { bookingId: input.bookingId } : {}),
      };
    }

    const payload =
      typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)
        : null;

    if (payload?.ok === true) {
      const skipped =
        typeof payload.skipped === "string" ? payload.skipped : undefined;
      const skippedCount =
        typeof payload.skipped === "number" && Number.isFinite(payload.skipped)
          ? payload.skipped
          : undefined;
      return {
        ok: true,
        ...(skipped ? { skipped } : {}),
        ...(skippedCount != null ? { skippedCount } : {}),
        ...(input.bookingId ? { bookingId: input.bookingId } : {}),
        ...(typeof payload.digest_date === "string"
          ? { digestDate: payload.digest_date }
          : {}),
        ...(asCount(payload.sent) != null ? { sent: asCount(payload.sent) } : {}),
        ...(asCount(payload.failed) != null
          ? { failed: asCount(payload.failed) }
          : {}),
        ...(asCount(payload.soft_failed) != null
          ? { softFailed: asCount(payload.soft_failed) }
          : {}),
        ...(asCount(payload.parks) != null
          ? { parks: asCount(payload.parks) }
          : {}),
      };
    }

    const errName =
      typeof payload?.error === "string" ? payload.error : "unknown";
    console.error("[bookings] park-ops email function returned error", {
      mode: input.mode,
      bookingId: input.bookingId,
      error: errName,
    });
    return {
      ok: false,
      error: errName,
      retryable:
        typeof payload?.retryable === "boolean" ? payload.retryable : true,
      ...(input.bookingId ? { bookingId: input.bookingId } : {}),
    };
  } catch (err) {
    console.error("[bookings] park-ops email unexpected failure", {
      mode: input.mode,
      bookingId: input.bookingId,
      err,
    });
    return {
      ok: false,
      error: err instanceof Error ? err.message : "unexpected",
      retryable: true,
      ...(input.bookingId ? { bookingId: input.bookingId } : {}),
    };
  }
}

export async function requestOwnerBookingNotification(input: {
  bookingId: string;
  invoke?: ParkOpsEmailInvoker;
}): Promise<RequestParkOpsEmailResult> {
  return requestParkOpsEmail({
    mode: "booking_confirmed",
    bookingId: input.bookingId,
    invoke: input.invoke,
  });
}
