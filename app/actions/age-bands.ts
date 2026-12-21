"use server";

import { parseAgeBandsForWrite } from "@/lib/age-band-admin";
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

function mapAgeBandWriteError(error: PostgrestError): ActionResult<never> {
  if (error.code === "22023") {
    const reason =
      typeof error.details === "string" ? error.details.trim() : "invalid_bands";
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "age_bands",
      reason,
    });
  }
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  return mapPostgrestError(error);
}

function revalidateAgeBandPages(campgroundId: string) {
  revalidateLocalizedPath(routes.home());
  // Layout covers the detail page and nested `/sites/[siteId]/book`.
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId), "layout");
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(campgroundId));
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundAgeBands(campgroundId),
  );
}

/** Replace a park's child age bands via `set_campground_age_bands`. */
export async function setCampgroundAgeBandsAction({
  campgroundId,
  bands,
}: {
  campgroundId: string;
  bands: unknown;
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

  const parsed = parseAgeBandsForWrite(bands);
  if (!parsed.ok) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "age_bands",
      reason: parsed.reason,
    });
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("set_campground_age_bands", {
      p_campground_id: campgroundId,
      p_bands: parsed.bands,
    });
    if (error) {
      return mapAgeBandWriteError(error);
    }
    revalidateAgeBandPages(campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
