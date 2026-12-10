"use server";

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
  parseSiteAvailabilityBlockInput,
  type ParseSiteAvailabilityBlockReason,
} from "@/lib/site-availability-blocks";
import {
  handleDbResponse,
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";

function revalidateAvailabilityPages(campgroundId: string, siteId: string) {
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundSiteAvailability(campgroundId, siteId),
  );
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundSiteView(campgroundId, siteId),
  );
}

/** Server parse failure: reason in details for the same UI copy as client. */
function mapParseReason(
  reason: ParseSiteAvailabilityBlockReason,
): ActionResult<never> {
  const code =
    reason === "note_too_long"
      ? CommonErrorCode.COMMON_FIELD_TOO_LONG
      : CommonErrorCode.COMMON_INVALID_FIELD;
  return resultError(code, { reason, field: "availability" });
}

async function assertSiteInCampground(
  supabase: SupabaseClient,
  campgroundId: string,
  siteId: string,
): Promise<ActionResult<{ id: string }>> {
  return handleDbSingle(
    supabase
      .from("sites")
      .select("id")
      .eq("id", siteId)
      .eq("campground_id", campgroundId)
      .single(),
  );
}

export async function createSiteAvailabilityBlockAction(
  campgroundId: string,
  siteId: string,
  input: { firstNight: string; lastNight: string; note?: string | null },
): Promise<ActionResult<{ id: string }>> {
  try {
    if (!isUuid(campgroundId) || !isUuid(siteId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_id",
      });
    }

    const auth = await requireParkOps({ campgroundId });
    if (!auth.success) {
      return auth;
    }

    const parsed = parseSiteAvailabilityBlockInput(input);
    if (!parsed.ok) {
      return mapParseReason(parsed.reason);
    }

    const supabase = await createClient();

    const siteCheck = await assertSiteInCampground(
      supabase,
      campgroundId,
      siteId,
    );
    if (!siteCheck.success) {
      return siteCheck;
    }

    // Do not send created_by — trigger always stamps auth.uid().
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
    if (!isUuid(campgroundId) || !isUuid(siteId) || !isUuid(blockId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "id",
      });
    }

    const auth = await requireParkOps({ campgroundId });
    if (!auth.success) {
      return auth;
    }

    const supabase = await createClient();

    const siteCheck = await assertSiteInCampground(
      supabase,
      campgroundId,
      siteId,
    );
    if (!siteCheck.success) {
      return siteCheck;
    }

    const deleted = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .delete()
        .eq("id", blockId)
        .eq("site_id", siteId)
        .select("id"),
    );

    if (!deleted.success) {
      return deleted;
    }

    if (!deleted.data || deleted.data.length === 0) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    revalidateAvailabilityPages(campgroundId, siteId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
