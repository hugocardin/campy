"use server";

import {
  ActionResult,
  CommonErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  parseSiteAvailabilityBlockInput,
  type ParseSiteAvailabilityBlockErr,
} from "@/lib/site-availability-blocks";
import {
  handleDbNoData,
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";

function revalidateAvailabilityPages(campgroundId: string, siteId: string) {
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundSiteAvailability(campgroundId, siteId),
  );
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundSiteView(campgroundId, siteId),
  );
}

function mapParseReason(
  reason: ParseSiteAvailabilityBlockErr["reason"],
): ActionResult<never> {
  switch (reason) {
    case "invalid_start":
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "starts_on",
      });
    case "invalid_end":
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "ends_on",
      });
    case "range":
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "ends_on",
        reason: "range",
      });
    case "too_long":
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "ends_on",
        reason: "too_long",
      });
    case "note_too_long":
      return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG, {
        field: "note",
      });
    case "note_control":
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "note",
      });
  }
}

export async function createSiteAvailabilityBlockAction(
  campgroundId: string,
  siteId: string,
  input: { startsOn: string; endsOn: string; note?: string | null },
): Promise<ActionResult<{ id: string }>> {
  try {
    const auth = await requirePlatformAdmin();
    if (!auth.success) {
      return auth;
    }

    if (!isUuid(campgroundId) || !isUuid(siteId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_id",
      });
    }

    const parsed = parseSiteAvailabilityBlockInput(input);
    if (!parsed.ok) {
      return mapParseReason(parsed.reason);
    }

    const supabase = await createClient();

    // Ensure site belongs to the campground (admin UI path).
    const siteCheck = await handleDbSingle(
      supabase
        .from("sites")
        .select("id")
        .eq("id", siteId)
        .eq("campground_id", campgroundId)
        .single(),
    );
    if (!siteCheck.success) {
      return siteCheck;
    }

    const insert = await handleDbSingle(
      supabase
        .from("site_availability_blocks")
        .insert({
          site_id: siteId,
          starts_on: parsed.startsOn,
          ends_on: parsed.endsOn,
          note: parsed.note,
        })
        .select("id")
        .single(),
    );

    if (!insert.success) {
      return insert;
    }

    revalidateAvailabilityPages(campgroundId, siteId);
    return resultSuccess({ id: (insert.data as { id: string }).id });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function deleteSiteAvailabilityBlockAction(
  campgroundId: string,
  siteId: string,
  blockId: string,
): Promise<ActionResult> {
  try {
    const auth = await requirePlatformAdmin();
    if (!auth.success) {
      return auth;
    }

    if (!isUuid(campgroundId) || !isUuid(siteId) || !isUuid(blockId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "id",
      });
    }

    const supabase = await createClient();

    const result = await handleDbNoData(
      supabase
        .from("site_availability_blocks")
        .delete()
        .eq("id", blockId)
        .eq("site_id", siteId),
    );

    if (!result.success) {
      return result;
    }

    revalidateAvailabilityPages(campgroundId, siteId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
