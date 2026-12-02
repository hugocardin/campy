import "server-only";

import {
  buildConfirmationEmailPersistPatch,
  type ConfirmationEmailOutcomeInput,
} from "@/lib/bookings/confirmation-email-retry";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";

/**
 * Persist attempt / last_error after an invoke. Never throws — email must stay
 * soft-fail for booking confirm and for the #93 sweeper.
 */
export async function persistConfirmationEmailOutcome(input: {
  bookingId: string;
  currentAttemptCount: number;
  outcome: ConfirmationEmailOutcomeInput;
  nowIso?: string;
}): Promise<void> {
  const patch = buildConfirmationEmailPersistPatch(
    input.currentAttemptCount,
    input.outcome,
    input.nowIso,
  );
  if (!patch) return;

  try {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from("bookings")
      .update(patch)
      .eq("id", input.bookingId)
      .is("confirmation_email_sent_at", null);

    if (error) {
      console.error("[bookings] confirmation email outcome persist failed", {
        bookingId: input.bookingId,
        error,
      });
    }
  } catch (err) {
    console.error("[bookings] confirmation email outcome persist threw", {
      bookingId: input.bookingId,
      err,
    });
  }
}
