/**
 * #196 slice 2 park-ops email helpers (app side).
 * Edge Function: supabase/functions/send-park-ops-email
 */

export const PARK_OPS_EMAIL_FUNCTION = "send-park-ops-email" as const;

export type ParkOpsEmailMode = "booking_confirmed" | "arrivals_digest";

export type ParkOpsEmailInvokeBody =
  | { mode: "booking_confirmed"; booking_id: string }
  | { mode: "arrivals_digest"; digest_date?: string };

export function buildParkOpsEmailInvokeBody(input: {
  mode: ParkOpsEmailMode;
  bookingId?: string;
  digestDate?: string;
}): ParkOpsEmailInvokeBody {
  if (input.mode === "booking_confirmed") {
    return {
      mode: "booking_confirmed",
      booking_id: input.bookingId ?? "",
    };
  }
  const body: ParkOpsEmailInvokeBody = { mode: "arrivals_digest" };
  if (input.digestDate) body.digest_date = input.digestDate;
  return body;
}
