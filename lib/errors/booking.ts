/**
 * Guest booking action codes (D5). Distinct from DbErrorCode Postgres maps.
 */
export const BookingErrorCode = {
  /** Simulated (or future real) payment declined / failed. */
  BOOKING_PAYMENT_FAILED: "BOOKING_PAYMENT_FAILED",
  /** Pending hold expired before pay/confirm. */
  BOOKING_HOLD_EXPIRED: "BOOKING_HOLD_EXPIRED",
} as const;

export type BookingErrorCodeType =
  (typeof BookingErrorCode)[keyof typeof BookingErrorCode];
