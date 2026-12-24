import "server-only";

import { ActionResult, resultSuccess } from "@/lib/errors";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/**
 * Renewal holds that are still live on the park's local date.
 * Matches `seasonal_renewal_hold_is_live`: a null deadline stays live, and the
 * hold ends once the park date reaches `renewal_deadline`.
 */
export async function liveRenewalHoldIds(
  campgroundId: string,
  bookingIds: readonly string[],
  parkToday: string,
): Promise<ActionResult<ReadonlySet<string>>> {
  try {
    const access = await requireParkOps({ campgroundId });
    if (!access.success) return access;

    const ids = [...new Set(bookingIds.filter((id) => id.length > 0))];
    if (ids.length === 0) return resultSuccess(new Set());

    const supabase = await createClient();
    const bookingsResult = await handleDbResponse(
      supabase.from("bookings").select("id, season_id").in("id", ids),
    );
    if (!bookingsResult.success) return bookingsResult;

    const seasonsResult = await handleDbResponse(
      supabase
        .from("campground_seasons")
        .select("id, renewal_deadline")
        .eq("campground_id", campgroundId),
    );
    if (!seasonsResult.success) return seasonsResult;

    const deadlineBySeason = new Map<string, string | null>();
    for (const row of seasonsResult.data as {
      id?: unknown;
      renewal_deadline?: unknown;
    }[]) {
      if (typeof row.id !== "string") continue;
      deadlineBySeason.set(
        row.id,
        typeof row.renewal_deadline === "string" ? row.renewal_deadline : null,
      );
    }

    const live = new Set<string>();
    for (const row of bookingsResult.data as {
      id?: unknown;
      season_id?: unknown;
    }[]) {
      if (typeof row.id !== "string" || typeof row.season_id !== "string") {
        continue;
      }
      if (!deadlineBySeason.has(row.season_id)) continue;
      const deadline = deadlineBySeason.get(row.season_id) ?? null;
      if (deadline == null || parkToday < deadline) {
        live.add(row.id);
      }
    }

    return resultSuccess(live);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
