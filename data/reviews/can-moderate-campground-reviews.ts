import "server-only";

import { ActionResult, resultSuccess } from "@/lib/errors";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * Whether the signed-in user may hide/unhide reviews for this park
 * (owner / admin / platform_admin). Uses SQL helper (#103).
 */
export const canModerateCampgroundReviews = cache(
  async (campgroundId: string): Promise<ActionResult<boolean>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc(
        "can_moderate_campground_reviews",
        { p_campground_id: campgroundId },
      );

      if (error) {
        return handleUnexpectedError(error);
      }

      return resultSuccess(data === true);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
