import "server-only";

import { ActionResult, resultSuccess } from "@/lib/errors";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * Review ids the caller has already flagged at this park (#103).
 * Omits dismissed only when a later content edit makes re-flag succeed
 * (same gate as `flag_campground_review`); otherwise keeps dismissed so the
 * UI does not offer a doomed flag button.
 */
export const getMyFlaggedReviewIdsForCampground = cache(
  async (campgroundId: string): Promise<ActionResult<string[]>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc("my_flagged_review_ids", {
        p_campground_id: campgroundId,
      });

      if (error) {
        return handleUnexpectedError(error);
      }

      if (!Array.isArray(data)) {
        return resultSuccess([]);
      }

      return resultSuccess(
        data.filter((id): id is string => typeof id === "string"),
      );
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
