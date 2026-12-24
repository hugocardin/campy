import {
  BOOKING_CANCELLATION_FUNCTION,
  buildBookingCancellationInvokeBody,
} from "@/lib/bookings/cancellation-email";
import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

export type RequestBookingCancellationEmailResult =
  | { ok: true; skipped?: string; bookingId: string }
  | {
      ok: false;
      error: string;
      status?: number;
      retryable?: boolean;
      bookingId: string;
    };

type FunctionsInvokeResult = {
  data: unknown;
  error: { message?: string; context?: unknown; name?: string } | null;
};

export type BookingCancellationInvoker = (input: {
  bookingId: string;
}) => Promise<FunctionsInvokeResult>;

async function defaultInvoke(input: {
  bookingId: string;
}): Promise<FunctionsInvokeResult> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const invokeSecret =
    process.env.BOOKING_CONFIRMATION_INVOKE_SECRET?.trim() || "";
  return admin.functions.invoke(BOOKING_CANCELLATION_FUNCTION, {
    body: buildBookingCancellationInvokeBody(input),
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

/**
 * Ask the Edge Function to email the guest after the park cancels.
 * Never throws — callers must not undo the cancellation on email errors.
 */
export async function requestBookingCancellationEmail(input: {
  bookingId: string;
  invoke?: BookingCancellationInvoker;
}): Promise<RequestBookingCancellationEmailResult> {
  const invoke = input.invoke ?? defaultInvoke;
  try {
    const { data, error } = await invoke({ bookingId: input.bookingId });

    if (error) {
      const fromHttp = await readFunctionsHttpErrorBody(error);
      if (fromHttp) {
        console.error("[bookings] cancellation email function HTTP error", {
          bookingId: input.bookingId,
          error: fromHttp.errorName,
          status: fromHttp.status,
        });
        return {
          ok: false,
          error: fromHttp.errorName,
          bookingId: input.bookingId,
          retryable: fromHttp.retryable,
          ...(fromHttp.status != null ? { status: fromHttp.status } : {}),
        };
      }

      const retryable =
        error instanceof FunctionsFetchError ||
        error instanceof FunctionsRelayError ||
        error.name === "FunctionsFetchError" ||
        error.name === "FunctionsRelayError";
      console.error("[bookings] cancellation email invoke error", {
        bookingId: input.bookingId,
        message: error.message,
        name: error.name,
      });
      return {
        ok: false,
        error: error.message ?? "invoke_failed",
        bookingId: input.bookingId,
        retryable,
      };
    }

    const payload =
      typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)
        : null;

    if (payload?.ok === true) {
      const skipped =
        typeof payload.skipped === "string" ? payload.skipped : undefined;
      return {
        ok: true,
        bookingId: input.bookingId,
        ...(skipped ? { skipped } : {}),
      };
    }

    const errName =
      typeof payload?.error === "string" ? payload.error : "unknown";
    console.error("[bookings] cancellation email function returned error", {
      bookingId: input.bookingId,
      error: errName,
    });
    return {
      ok: false,
      error: errName,
      bookingId: input.bookingId,
      retryable: true,
    };
  } catch (err) {
    console.error("[bookings] cancellation email unexpected failure", {
      bookingId: input.bookingId,
      err,
    });
    return {
      ok: false,
      error: err instanceof Error ? err.message : "unexpected",
      bookingId: input.bookingId,
      retryable: true,
    };
  }
}
