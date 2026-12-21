import {
  parseAgeBandsSnapshot,
  type CampgroundAgeBand,
} from "@/lib/age-band-pricing";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/** Live age bands for a park. Empty array = no-bands fallback. */
export const getCampgroundAgeBands = cache(
  async (
    campgroundId: string,
  ): Promise<ActionResult<CampgroundAgeBand[]>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc(
        "campground_age_bands_snapshot",
        { p_campground_id: campgroundId },
      );
      if (error) {
        return mapPostgrestError(error);
      }
      // PostgREST returns the jsonb value itself (an array), not a row set.
      const snapshot = Array.isArray(data)
        ? data
        : data != null &&
            typeof data === "object" &&
            Array.isArray((data as { campground_age_bands_snapshot?: unknown }).campground_age_bands_snapshot)
          ? (data as { campground_age_bands_snapshot: unknown[] })
              .campground_age_bands_snapshot
          : [];
      return resultSuccess(parseAgeBandsSnapshot(snapshot));
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
