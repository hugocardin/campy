import "server-only";

import type { SiteAvailabilityBlock } from "@/entities/site-availability-block";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

const BLOCK_COLUMNS =
  "id, site_id, starts_on, ends_on, note, created_at, updated_at" as const;

export const getAvailabilityBlocksForSite = cache(
  async (
    siteId: string,
  ): Promise<ActionResult<SiteAvailabilityBlock[]>> => {
    try {
      const supabase = await createClient();

      const result = await handleDbResponse(
        supabase
          .from("site_availability_blocks")
          .select(BLOCK_COLUMNS)
          .eq("site_id", siteId)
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
