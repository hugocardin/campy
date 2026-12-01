import {
  BOOKING_CONFIRMATION_FUNCTION,
  buildBookingConfirmationInvokeBody,
} from "@/lib/bookings/confirmation-email";

export type RequestBookingConfirmationEmailResult =
  | { ok: true; skipped?: string; bookingId: string }
  | { ok: false; error: string; status?: number; bookingId: string };

type FunctionsInvokeResult = {
  data: unknown;
  error: { message?: string } | null;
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
      console.error("[bookings] confirmation email invoke error", {
        bookingId: input.bookingId,
        message: error.message,
      });
      return {
        ok: false,
        error: error.message ?? "invoke_failed",
        bookingId: input.bookingId,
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
    };
  }
}
