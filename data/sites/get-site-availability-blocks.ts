import "server-only";

import type { SiteAvailabilityBlock } from "@/entities/site-availability-block";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { availabilityListFloorUtcDate } from "@/lib/site-availability-blocks";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

const BLOCK_COLUMNS =
  "id, site_id, starts_on, ends_on, note, created_at, updated_at" as const;

/**
 * Current + upcoming blocks (and a 1-day UTC margin for near-midnight).
 * Past ranges are omitted until a Phase E “show past” toggle.
 */
export const getAvailabilityBlocksForSite = cache(
  async (
    siteId: string,
  ): Promise<ActionResult<SiteAvailabilityBlock[]>> => {
    try {
      const supabase = await createClient();
      const floor = availabilityListFloorUtcDate();

      const result = await handleDbResponse(
        supabase
          .from("site_availability_blocks")
          .select(BLOCK_COLUMNS)
          .eq("site_id", siteId)
          .gte("ends_on", floor)
          .order("starts_on", { ascending: true })
          .order("id", { ascending: true }),
      );

      if (!result.success) {
        return result;
      }

      return resultSuccess(result.data as SiteAvailabilityBlock[]);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

/**
 * Current + upcoming blocks for every site in a campground (E2 park calendar).
 * Joins via sites.campground_id so RLS on sites + blocks both apply.
 */
export const getAvailabilityBlocksForCampground = cache(
  async (
    campgroundId: string,
  ): Promise<ActionResult<SiteAvailabilityBlock[]>> => {
    try {
      const supabase = await createClient();
      const floor = availabilityListFloorUtcDate();

      const sitesResult = await handleDbResponse(
        supabase.from("sites").select("id").eq("campground_id", campgroundId),
      );
      if (!sitesResult.success) {
        return sitesResult;
      }

      const siteIds = (sitesResult.data as { id: string }[]).map((s) => s.id);
      if (siteIds.length === 0) {
        return resultSuccess([]);
      }

      const result = await handleDbResponse(
        supabase
          .from("site_availability_blocks")
          .select(BLOCK_COLUMNS)
          .in("site_id", siteIds)
          .gte("ends_on", floor)
          .order("starts_on", { ascending: true })
          .order("id", { ascending: true }),
      );

      if (!result.success) {
        return result;
      }

      return resultSuccess(result.data as SiteAvailabilityBlock[]);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
