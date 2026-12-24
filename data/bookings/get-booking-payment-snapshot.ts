import "server-only";

import { ActionResult, resultError, resultSuccess } from "@/lib/errors";
import { DbErrorCode } from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type BookingPaymentSnapshot = {
  paymentMode: "online" | "pay_at_park";
  planCode: string;
  depositAmount: number;
  amountDueAtPark: number;
  totalPrice: number;
};

export async function getBookingPaymentSnapshot(
  bookingId: string,
): Promise<ActionResult<BookingPaymentSnapshot>> {
  try {
    if (!isUuid(bookingId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("bookings")
      .select(
        "payment_mode, plan_code, deposit_amount, amount_due_at_park, total_price",
      )
      .eq("id", bookingId)
      .maybeSingle();
    if (error) return mapPostgrestError(error);
    if (!data) return resultError(DbErrorCode.DB_NOT_FOUND);
    const paymentMode =
      data.payment_mode === "pay_at_park" ? "pay_at_park" : "online";
    return resultSuccess({
      paymentMode,
      planCode: typeof data.plan_code === "string" ? data.plan_code : "starter",
      depositAmount: Number(data.deposit_amount) || 0,
      amountDueAtPark: Number(data.amount_due_at_park) || 0,
      totalPrice: Number(data.total_price) || 0,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
