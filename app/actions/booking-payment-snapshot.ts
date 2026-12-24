"use server";

import {
  getBookingPaymentSnapshot,
  type BookingPaymentSnapshot,
} from "@/data/bookings/get-booking-payment-snapshot";
import type { ActionResult } from "@/lib/errors";

export async function getBookingPaymentSnapshotAction(
  bookingId: string,
): Promise<ActionResult<BookingPaymentSnapshot>> {
  return getBookingPaymentSnapshot(bookingId);
}
