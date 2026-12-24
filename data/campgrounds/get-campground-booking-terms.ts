import "server-only";

import {
  parseCampgroundBookingTerms,
  type CampgroundBookingTerms,
} from "@/lib/owner-plans";
import { ActionResult, resultError, resultSuccess } from "@/lib/errors";
import { DbErrorCode } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function getCampgroundBookingTerms(
  campgroundId: string,
): Promise<ActionResult<CampgroundBookingTerms>> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_campground_booking_terms", {
      p_campground_id: campgroundId,
    });
    if (error) return mapPostgrestError(error);
    const parsed = parseCampgroundBookingTerms(data);
    if (!parsed) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
