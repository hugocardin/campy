import {
  BOOKING_CONFIRMATION_FUNCTION,
  buildBookingConfirmationInvokeBody,
} from "@/lib/bookings/confirmation-email";
import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

export type RequestBookingConfirmationEmailResult =
  | { ok: true; skipped?: string; bookingId: string }
  | {
      ok: false;
      error: string;
      status?: number;
      /**
       * Whether a later retry may succeed. `undefined` is treated as
       * unknown → callers (Phase F / #93 sweeper) should retry.
       */
      retryable?: boolean;
      bookingId: string;
    };

type FunctionsInvokeResult = {
  data: unknown;
  error: { message?: string; context?: unknown; name?: string } | null;
};

export type BookingConfirmationInvoker = (input: {
  bookingId: string;
  locale?: string | null;
}) => Promise<FunctionsInvokeResult>;

async function defaultInvoke(input: {
  bookingId: string;
  locale?: string | null;
}): Promise<FunctionsInvokeResult> {
  // Lazy so unit tests can inject `invoke` without loading server-only admin.
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const body = buildBookingConfirmationInvokeBody(input);
  const invokeSecret =
    process.env.BOOKING_CONFIRMATION_INVOKE_SECRET?.trim() || "";
  return admin.functions.invoke(BOOKING_CONFIRMATION_FUNCTION, {
    body,
    headers: invokeSecret
      ? { "x-campy-booking-email-secret": invokeSecret }
      : undefined,
  });
}

function defaultRetryableForStatus(status: number | undefined): boolean {
  if (status == null) return true;
  if (status >= 500 || status === 429) return true;
  // Other 4xx: usually not retryable unless the function body said otherwise.
  return false;
}

async function readFunctionsHttpErrorBody(
  error: unknown,
): Promise<{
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
 * Ask the Edge Function to email the guest after a booking is confirmed.
 * Never throws — callers must not fail the booking on email errors.
 */
export async function requestBookingConfirmationEmail(input: {
  bookingId: string;
  locale?: string | null;
  invoke?: BookingConfirmationInvoker;
}): Promise<RequestBookingConfirmationEmailResult> {
  const invoke = input.invoke ?? defaultInvoke;
  try {
    const { data, error } = await invoke({
      bookingId: input.bookingId,
      locale: input.locale,
    });

    if (error) {
      const fromHttp = await readFunctionsHttpErrorBody(error);
      if (fromHttp) {
        console.error("[bookings] confirmation email function HTTP error", {
          bookingId: input.bookingId,
          error: fromHttp.errorName,
          status: fromHttp.status,
          retryable: fromHttp.retryable,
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
      console.error("[bookings] confirmation email invoke error", {
        bookingId: input.bookingId,
        message: error.message,
        name: error.name,
        retryable,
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
    console.error("[bookings] confirmation email function returned error", {
      bookingId: input.bookingId,
      error: errName,
      data,
    });
    return {
      ok: false,
      error: errName,
      bookingId: input.bookingId,
      ...(typeof payload?.retryable === "boolean"
        ? { retryable: payload.retryable }
        : { retryable: true }),
    };
  } catch (err) {
    console.error("[bookings] confirmation email unexpected failure", {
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
