import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * True when live bookings on this park already share a checkout/arrival day.
 * Park-ops only. Does not change those bookings.
 */
export const getCampgroundHasSharedTurnoverDay = cache(
  async (campgroundId: string): Promise<ActionResult<boolean>> => {
    try {
      const access = await requireParkOps({ campgroundId });
      if (!access.success) {
        return access;
      }

      const supabase = await createClient();
      const { data, error } = await supabase.rpc(
        "campground_has_shared_turnover_day",
        { p_campground_id: campgroundId },
      );

      if (error) {
        return mapPostgrestError(error);
      }

      return resultSuccess(data === true);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
