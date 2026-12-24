import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { CANCEL_EXPIRED_HOLDS_LIMIT } from "@/lib/bookings/hold";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";

export type CancelExpiredHoldsSuccess = {
  kind: "success";
  cancelled: number;
  limit: number;
};

export type CancelExpiredHoldsRpcError = {
  kind: "rpc_error";
  error: PostgrestError;
};

export type CancelExpiredHoldsResult =
  | CancelExpiredHoldsSuccess
  | CancelExpiredHoldsRpcError;

/**
 * Service-role call to `cancel_expired_booking_holds` (#82).
 * Shared by the cron HTTP route (and future admin one-shot if needed).
 */
export async function executeCancelExpiredBookingHolds(opts?: {
  limit?: number;
}): Promise<CancelExpiredHoldsResult> {
  const limit = opts?.limit ?? CANCEL_EXPIRED_HOLDS_LIMIT;
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("cancel_expired_booking_holds", {
    p_limit: limit,
  });

  if (error) {
    return { kind: "rpc_error", error };
  }

  if (typeof data !== "number" || !Number.isFinite(data) || data < 0) {
    throw new Error("cancel_expired_booking_holds returned a non-count value");
  }

  const seasonal = await supabase.rpc(
    "release_expired_seasonal_renewal_holds",
    { p_limit: limit },
  );
  if (seasonal.error) {
    return { kind: "rpc_error", error: seasonal.error };
  }
  if (
    typeof seasonal.data !== "number" ||
    !Number.isFinite(seasonal.data) ||
    seasonal.data < 0
  ) {
    throw new Error(
      "release_expired_seasonal_renewal_holds returned a non-count value",
    );
  }

  return { kind: "success", cancelled: data + seasonal.data, limit };
}
