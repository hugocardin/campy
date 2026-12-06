import "server-only";

import { ActionResult, resultSuccess } from "@/lib/errors";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * Whether the signed-in user may post a public owner reply for this park.
 * V1: park owner only (`is_campground_park_owner`). Admin/platform_admin
 * reply-as-park is deferred (#103 L2.5 / #118).
 */
export const canOwnerReplyCampgroundReviews = cache(
  async (campgroundId: string): Promise<ActionResult<boolean>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc("is_campground_park_owner", {
        p_campground_id: campgroundId,
      });

      if (error) {
        return handleUnexpectedError(error);
      }

      return resultSuccess(data === true);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
