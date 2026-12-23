import "server-only";

import {
  parseMyBookingListRow,
  type MyBookingListItem,
} from "@/lib/bookings/my-bookings-list";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/**
 * Guest list select: granted booking columns plus status / site embeds.
 * Keep aligned with `BOOKING_GUEST_COLUMNS`. Never `select('*')`.
 */
const MY_BOOKINGS_LIST_SELECT =
  "id, user_id, site_id, check_in, check_out, nights, total_price, status_id, hold_expires_at, pending_since, guest_count, adult_count, child_ages, age_bands_snapshot, pet_count, pet_fee_snapshot, created_at, updated_at, booking_statuses(name), sites(id, name, campground_id)";

type ParkNameRow = {
  id: string;
  name: string;
  currency: string | null;
};

async function loadParkNames(
  supabase: Awaited<ReturnType<typeof createClient>>,
  campgroundIds: string[],
): Promise<Map<string, ParkNameRow>> {
  const parks = new Map<string, ParkNameRow>();
  if (campgroundIds.length === 0) return parks;

  const guestParks = await handleDbResponse(
    supabase
      .from("v_campgrounds")
      .select("id, name, currency")
      .in("id", campgroundIds),
  );
  if (guestParks.success) {
    for (const row of guestParks.data as ParkNameRow[]) {
      parks.set(row.id, row);
    }
  }

  const missing = campgroundIds.filter((id) => !parks.has(id));
  if (missing.length === 0) return parks;

  // Inactive owned / support-visible parks are absent from v_campgrounds.
  const managed = await handleDbResponse(
    supabase.from("campgrounds").select("id, name, currency").in("id", missing),
  );
  if (managed.success) {
    for (const row of managed.data as ParkNameRow[]) {
      parks.set(row.id, row);
    }
  }

  return parks;
}

/**
 * Signed-in guest's own bookings (all statuses). App filter is `user_id` so
 * park-owner / platform-admin SELECT policies cannot widen this list.
 */
export async function listMyBookings(
  userId: string,
): Promise<ActionResult<MyBookingListItem[]>> {
  try {
    const supabase = await createClient();
    const result = await handleDbResponse(
      supabase
        .from("bookings")
        .select(MY_BOOKINGS_LIST_SELECT)
        .eq("user_id", userId)
        .order("created_at", { ascending: false }),
    );
    if (!result.success) {
      return result;
    }

    const parsed: MyBookingListItem[] = [];
    for (const raw of result.data) {
      const row = parseMyBookingListRow(raw);
      if (row) parsed.push(row);
    }

    if (result.data.length > 0 && parsed.length === 0) {
      return handleUnexpectedError(
        new Error("listMyBookings: no rows parsed"),
      );
    }

    const campgroundIds = [
      ...new Set(
        parsed
          .map((row) => row.campgroundId)
          .filter((id): id is string => id != null),
      ),
    ];
    const parks = await loadParkNames(supabase, campgroundIds);

    return resultSuccess(
      parsed.map((row) => {
        if (!row.campgroundId) return row;
        const park = parks.get(row.campgroundId);
        if (!park) return row;
        return {
          ...row,
          campgroundName: park.name,
          currency: park.currency,
        };
      }),
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
