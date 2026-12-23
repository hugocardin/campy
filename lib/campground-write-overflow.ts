/**
 * Postgres `22003` numeric overflow does not name the column.
 * `commission_value` and `pet_fee_amount` are both numeric(8,2), so the field
 * can be identified only when exactly one of those columns was written.
 */
export type CampgroundNumericOverflowField =
  | "campground.pet_fee_amount"
  | "campground.commission_value";

export function campgroundNumericOverflowField(wrote: {
  petFeeAmount: boolean;
  commissionValue: boolean;
}): CampgroundNumericOverflowField | null {
  if (wrote.petFeeAmount && !wrote.commissionValue) {
    return "campground.pet_fee_amount";
  }
  if (wrote.commissionValue && !wrote.petFeeAmount) {
    return "campground.commission_value";
  }
  return null;
}
