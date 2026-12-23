import { isMissingCampgroundPhotosColumn } from "@/lib/campground-hero-photos";
import { coerceSitePhotoEntries } from "@/lib/park-media";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * Guest gallery URLs for an active park. `v_campgrounds` omits `photos`;
 * slice 1 grants SELECT on `campgrounds.photos`. If the shared project has
 * not applied that migration, return an empty gallery so the detail page
 * still renders with the cover fallback.
 */
export const getCampgroundGalleryPhotos = cache(
  async (campgroundId: string): Promise<ActionResult<string[]>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase
        .from("campgrounds")
        .select("photos")
        .eq("id", campgroundId)
        .eq("active", true)
        .maybeSingle();

      if (error) {
        if (isMissingCampgroundPhotosColumn(error)) {
          return resultSuccess([]);
        }
        return mapPostgrestError(error);
      }

      if (!data) {
        return resultSuccess([]);
      }

      return resultSuccess(
        coerceSitePhotoEntries((data as { photos?: unknown }).photos),
      );
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
