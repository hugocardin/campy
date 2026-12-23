import {
  DEFAULT_CAMPGROUND_PET_FEES,
  parseCampgroundPetFees,
  type CampgroundPetFees,
} from "@/lib/pet-fees";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

/**
 * Guest-readable pet fee columns (#165). `v_campgrounds` omits them; anon has
 * SELECT on `campgrounds.pet_fee_amount` / `pet_fee_mode` for active parks.
 */
export const getCampgroundPetFees = cache(
  async (campgroundId: string): Promise<ActionResult<CampgroundPetFees>> => {
    try {
      const supabase = await createClient();
      const result = await handleDbSingle(
        supabase
          .from("campgrounds")
          .select("pet_fee_amount, pet_fee_mode")
          .eq("id", campgroundId)
          .eq("active", true)
          .single(),
      );
      if (!result.success) {
        return result;
      }
      return resultSuccess(
        parseCampgroundPetFees(
          result.data as { pet_fee_amount?: unknown; pet_fee_mode?: unknown },
        ),
      );
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

/**
 * Park-ops pet fees for any manageable park, including inactive.
 * Direct SELECT — `get_campgrounds_admin` / `v_campgrounds_admin` omit these columns.
 */
export const getCampgroundPetFeesForParkOps = cache(
  async (campgroundId: string): Promise<ActionResult<CampgroundPetFees>> => {
    try {
      const supabase = await createClient();
      const result = await handleDbSingle(
        supabase
          .from("campgrounds")
          .select("pet_fee_amount, pet_fee_mode")
          .eq("id", campgroundId)
          .single(),
      );
      if (!result.success) {
        return result;
      }
      return resultSuccess(
        parseCampgroundPetFees(
          result.data as { pet_fee_amount?: unknown; pet_fee_mode?: unknown },
        ),
      );
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

export { DEFAULT_CAMPGROUND_PET_FEES };
