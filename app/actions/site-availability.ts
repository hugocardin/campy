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
        .select("id, name")
        .eq("campground_id", campgroundId)
        .in("id", sitesParsed.siteIds),
    );
    if (!owned.success) {
      return owned;
    }

    const ownedRows = owned.data as { id: string; name: string }[];
    const ownedIds = new Set(ownedRows.map((row) => row.id));
    if (ownedIds.size !== sitesParsed.siteIds.length) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_ids",
        reason: "not_in_campground",
      });
    }

    const siteNameById = new Map(
      ownedRows.map((row) => [row.id, row.name] as const),
    );

    // Pre-check overlapping blocks so the UI can name conflicting sites.
    const overlapBlocks = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .select("site_id, sites!inner(campground_id)")
        .eq("sites.campground_id", campgroundId)
        .in("site_id", sitesParsed.siteIds)
        .lt("starts_on", parsed.endsOn)
        .gt("ends_on", parsed.startsOn),
    );
    if (!overlapBlocks.success) {
      return overlapBlocks;
    }

    const blockConflictIds = [
      ...new Set(
        (overlapBlocks.data as { site_id: string }[]).map((r) => r.site_id),
      ),
    ];
    if (blockConflictIds.length > 0) {
      return resultError(DbErrorCode.DB_AVAILABILITY_BLOCK_OVERLAP, {
        conflictKind: "overlap",
        conflictSiteIds: blockConflictIds,
        conflictSiteNames: blockConflictIds.map(
          (id) => siteNameById.get(id) ?? id,
        ),
      });
    }

    // Bookings SELECT: park owner + platform_admin only (support admin RLS-blind).
    const overlapBookings = await handleDbResponse(
      supabase
        .from("bookings")
        .select(
          "site_id, sites!inner(campground_id), booking_statuses!inner(name)",
        )
        .eq("sites.campground_id", campgroundId)
        .in("site_id", sitesParsed.siteIds)
        .in("booking_statuses.name", ["pending", "confirmed", "renewal_hold"])
        .lt("check_in", parsed.endsOn)
        .gt("check_out", parsed.startsOn),
    );
    if (overlapBookings.success) {
      const bookingConflictIds = [
        ...new Set(
          (overlapBookings.data as { site_id: string }[]).map((r) => r.site_id),
        ),
      ];
      if (bookingConflictIds.length > 0) {
        return resultError(DbErrorCode.DB_AVAILABILITY_BLOCK_HAS_BOOKINGS, {
          conflictKind: "bookings",
          conflictSiteIds: bookingConflictIds,
          conflictSiteNames: bookingConflictIds.map(
            (id) => siteNameById.get(id) ?? id,
          ),
        });
      }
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
      // Race after pre-check: name sites for block-overlap only. Do not run
      // this for HAS_BOOKINGS — overlapping blocks are a different cause and
      // support admin cannot SELECT bookings for a correct site list.
      if (insert.errorCode === DbErrorCode.DB_AVAILABILITY_BLOCK_OVERLAP) {
        const followUp = await handleDbResponse(
          supabase
            .from("site_availability_blocks")
            .select("site_id")
            .in("site_id", sitesParsed.siteIds)
            .lt("starts_on", parsed.endsOn)
            .gt("ends_on", parsed.startsOn),
        );
        if (followUp.success) {
          const ids = [
            ...new Set(
              (followUp.data as { site_id: string }[]).map((r) => r.site_id),
            ),
          ];
          if (ids.length > 0) {
            return resultError(insert.errorCode, {
              ...(insert.details ?? {}),
              conflictKind: "overlap",
              conflictSiteIds: ids,
              conflictSiteNames: ids.map((id) => siteNameById.get(id) ?? id),
            });
          }
        }
      }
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
 * site in the campground before delete (inner join — no park-wide site id list).
 * Accepts any block id in the park, including past ranges not shown in the UI.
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

    const existing = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .select("id, site_id, sites!inner(campground_id)")
        .eq("sites.campground_id", campgroundId)
        .in("id", parsed.blockIds),
    );
    if (!existing.success) {
      return existing;
    }

    const found = existing.data as { id: string; site_id: string }[];
    if (found.length !== parsed.blockIds.length) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const foundIds = found.map((row) => row.id);
    const deleted = await handleDbResponse(
      supabase
        .from("site_availability_blocks")
        .delete()
        .in("id", foundIds)
        .select("id"),
    );
    if (!deleted.success) {
      return deleted;
    }

    const deletedCount = (deleted.data as { id: string }[] | null)?.length ?? 0;
    const touchedSites = new Set(found.map((row) => row.site_id));

    // Always revalidate when any rows may have been removed (incl. partial).
    if (deletedCount > 0) {
      revalidateParkAvailability(campgroundId);
      for (const siteId of touchedSites) {
        revalidateLocalizedPath(
          routes.platformAdmin.campgroundSiteAvailability(campgroundId, siteId),
        );
      }
    }

    if (deletedCount !== found.length) {
      return resultError(DbErrorCode.DB_NOT_FOUND, {
        reason: "partial_delete",
        deleted: deletedCount,
        requested: found.length,
      });
    }

    return resultSuccess({ deleted: deletedCount });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
