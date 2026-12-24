"use server";

import {
  parsePetFeeModeInput,
  resolvePetFeeAmountWrite,
} from "@/lib/pet-fees";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError } from "@supabase/supabase-js";

function mapPetFeeWriteError(error: PostgrestError): ActionResult<never> {
  if (error.code === "23514") {
    if (/campgrounds_pet_fee_amount_chk/i.test(error.message)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.pet_fee_amount",
      });
    }
    if (/campgrounds_pet_fee_mode_chk/i.test(error.message)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.pet_fee_mode",
      });
    }
  }
  return mapPostgrestError(error);
}

function revalidatePetFeePages(campgroundId: string) {
  revalidateLocalizedPath(routes.home());
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId), "layout");
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(campgroundId));
  revalidateLocalizedPath(routes.platformAdmin.campgroundPetFees(campgroundId));
}

/** Save a park's per-pet fee amount and billing mode. */
export async function setCampgroundPetFeesAction({
  campgroundId,
  petFeeAmount,
  petFeeMode,
}: {
  campgroundId: string;
  petFeeAmount: unknown;
  petFeeMode: unknown;
}): Promise<ActionResult> {
  if (!isUuid(campgroundId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campgroundId",
    });
  }

  const auth = await requireParkOps({ campgroundId });
  if (!auth.success) {
    return auth;
  }

  const amount = resolvePetFeeAmountWrite(petFeeAmount, {
    defaultIfMissing: false,
  });
  if (amount == null) {
    return resultError(
      petFeeAmount == null
        ? CommonErrorCode.COMMON_MISSING_FIELD
        : CommonErrorCode.COMMON_INVALID_FIELD,
      { field: "campground.pet_fee_amount" },
    );
  }
  const mode = parsePetFeeModeInput(petFeeMode);
  if (mode == null) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.pet_fee_mode",
    });
  }

  try {
    const supabase = await createClient();
    const { data: updated, error } = await supabase
      .from("campgrounds")
      .update({
        pet_fee_amount: amount,
        pet_fee_mode: mode,
        updated_at: new Date().toISOString(),
      })
      .eq("id", campgroundId)
      .select("id")
      .single();
    if (error) {
      return mapPetFeeWriteError(error);
    }
    if (!updated) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    revalidatePetFeePages(campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
