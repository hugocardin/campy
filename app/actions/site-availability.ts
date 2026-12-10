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
  parseBulkBlockIds,
  parseBulkSiteIds,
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
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundAvailability(campgroundId),
  );
}

function revalidateParkAvailability(campgroundId: string) {
  revalidateLocalizedPath(
    routes.platformAdmin.campgroundAvailability(campgroundId),
  );
  revalidateLocalizedPath(routes.platformAdmin.campgroundSites(campgroundId));
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(campgroundId));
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

/**
 * Block the same inclusive night range on many sites in one park (E2).
 * All-or-nothing: multi-row insert fails together on overlap / booking conflict.
 */
export async function createBulkSiteAvailabilityBlocksAction(
  campgroundId: string,
  input: {
    siteIds: string[];
    firstNight: string;
    lastNight: string;
    note?: string | null;
  },
): Promise<ActionResult<{ created: number }>> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground_id",
      });
    }

    const auth = await requireParkOps({ campgroundId });
    if (!auth.success) {
      return auth;
    }

    const sitesParsed = parseBulkSiteIds(input.siteIds, isUuid);
    if (!sitesParsed.ok) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_ids",
        reason: sitesParsed.reason,
      });
    }

    const parsed = parseSiteAvailabilityBlockInput({
      firstNight: input.firstNight,
      lastNight: input.lastNight,
      note: input.note,
    });
    if (!parsed.ok) {
      return mapParseReason(parsed.reason);
    }

    const supabase = await createClient();

    const owned = await handleDbResponse(
      supabase
        .from("sites")
        .select("id")
        .eq("campground_id", campgroundId)
        .in("id", sitesParsed.siteIds),
    );
    if (!owned.success) {
      return owned;
    }

    const ownedIds = new Set(
      (owned.data as { id: string }[]).map((row) => row.id),
    );
    if (ownedIds.size !== sitesParsed.siteIds.length) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_ids",
        reason: "not_in_campground",
      });
    }

    const rows = sitesParsed.siteIds.map((siteId) => ({
      site_id: siteId,
      starts_on: parsed.startsOn,
      ends_on: parsed.endsOn,
      note: parsed.note,
    }));

    const insert = await handleDbResponse(
      supabase.from("site_availability_blocks").insert(rows).select("id"),
    );
    if (!insert.success) {
      return insert;
    }

    revalidateParkAvailability(campgroundId);
    for (const siteId of sitesParsed.siteIds) {
      revalidateLocalizedPath(
        routes.platformAdmin.campgroundSiteAvailability(campgroundId, siteId),
      );
    }

    return resultSuccess({
      created: (insert.data as { id: string }[]).length,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

/**
 * Remove many blocks in one park (E2 open). Verifies each block belongs to a
 * site in the campground before delete.
 */
export async function deleteBulkSiteAvailabilityBlocksAction(
  campgroundId: string,
  blockIds: string[],
): Promise<ActionResult<{ deleted: number }>> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground_id",
      });
    }

    const auth = await requireParkOps({ campgroundId });
    if (!auth.success) {
      return auth;
    }

    const parsed = parseBulkBlockIds(blockIds, isUuid);
    if (!parsed.ok) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "block_ids",
        reason: parsed.reason,
      });
    }

    const supabase = await createClient();

    const sitesResult = await handleDbResponse(
      supabase.from("sites").select("id").eq("campground_id", campgroundId),
    );
    if (!sitesResult.success) {
      return sitesResult;
    }

    const siteIds = (sitesResult.data as { id: string }[]).map((s) => s.id);
    if (siteIds.length === 0) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const existing = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .select("id, site_id")
        .in("id", parsed.blockIds)
        .in("site_id", siteIds),
    );
    if (!existing.success) {
      return existing;
    }

    const found = existing.data as { id: string; site_id: string }[];
    if (found.length !== parsed.blockIds.length) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const deleted = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .delete()
        .in(
          "id",
          found.map((row) => row.id),
        )
        .select("id"),
    );
    if (!deleted.success) {
      return deleted;
    }

    const deletedCount = (deleted.data as { id: string }[] | null)?.length ?? 0;
    if (deletedCount === 0) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    revalidateParkAvailability(campgroundId);
    const touchedSites = new Set(found.map((row) => row.site_id));
    for (const siteId of touchedSites) {
      revalidateLocalizedPath(
        routes.platformAdmin.campgroundSiteAvailability(campgroundId, siteId),
      );
    }

    return resultSuccess({ deleted: deletedCount });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
