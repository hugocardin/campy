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

export type CampgroundAvailabilityBlocksPayload = {
  blocks: SiteAvailabilityBlock[];
  /** Floor used for this fetch — pass to the calendar so SSR/client stay aligned. */
  listFloor: string;
};

/**
 * Current + upcoming blocks for every site in a campground (E2 park calendar).
 * Inner-join on sites avoids a second round-trip and a long `.in()` URL list.
 */
export const getAvailabilityBlocksForCampground = cache(
  async (
    campgroundId: string,
  ): Promise<ActionResult<CampgroundAvailabilityBlocksPayload>> => {
    try {
      const supabase = await createClient();
      const listFloor = availabilityListFloorUtcDate();

      const result = await handleDbResponse(
        supabase
          .from("site_availability_blocks")
          .select(`${BLOCK_COLUMNS}, sites!inner(campground_id)`)
          .eq("sites.campground_id", campgroundId)
          .gte("ends_on", listFloor)
          .order("starts_on", { ascending: true })
          .order("id", { ascending: true }),
      );

      if (!result.success) {
        return result;
      }

      const blocks = (
        result.data as (SiteAvailabilityBlock & { sites?: unknown })[]
      ).map((row) => {
        const { sites, ...block } = row;
        void sites;
        return block;
      });

      return resultSuccess({ blocks, listFloor });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
