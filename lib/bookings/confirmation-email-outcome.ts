import "server-only";

import {
  CONFIRMATION_EMAIL_MAX_ATTEMPTS,
  confirmationEmailErrorName,
  resolveConfirmationEmailOutcomeMode,
  type ConfirmationEmailOutcomeInput,
} from "@/lib/bookings/confirmation-email-retry";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";

/**
 * Persist attempt / last_error after an invoke via atomic RPC.
 * Never throws — email must stay soft-fail for booking confirm and #93 sweeper.
 *
 * `success` clears `last_error` even when the Edge Function already stamped
 * `confirmation_email_sent_at` (so prior failures don't linger on sent rows).
 */
export async function persistConfirmationEmailOutcome(input: {
  bookingId: string;
  outcome: ConfirmationEmailOutcomeInput;
}): Promise<void> {
  const mode = resolveConfirmationEmailOutcomeMode(input.outcome);
  const errorName =
    mode === "success" ? null : confirmationEmailErrorName(input.outcome);

  try {
    const admin = getSupabaseAdmin();
    const { error } = await admin.rpc("record_confirmation_email_outcome", {
      p_booking_id: input.bookingId,
      p_mode: mode,
      p_error: errorName,
      p_max_attempts: CONFIRMATION_EMAIL_MAX_ATTEMPTS,
    });

    if (error) {
      console.error("[bookings] confirmation email outcome persist failed", {
        bookingId: input.bookingId,
        mode,
        error,
      });
    }
  } catch (err) {
    console.error("[bookings] confirmation email outcome persist threw", {
      bookingId: input.bookingId,
      mode,
      err,
    });
  }
}
