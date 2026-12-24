import "server-only";

import {
  parseMyBookingListRow,
  type MyBookingListItem,
} from "@/lib/bookings/my-bookings-list";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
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
  "id, user_id, site_id, check_in, check_out, nights, total_price, status_id, hold_expires_at, pending_since, guest_count, adult_count, child_ages, age_bands_snapshot, pet_count, pet_fee_snapshot, stay_type, season_id, created_at, updated_at, booking_statuses(name), sites(id, name, campground_id)";

type ParkNameRow = {
  id: string;
  name: string;
  currency: string | null;
};

type ParkLookup = {
  parks: Map<string, ParkNameRow>;
  publicIds: Set<string>;
};

function bookingIdFromRaw(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = (raw as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

async function loadParkNames(
  supabase: Awaited<ReturnType<typeof createClient>>,
  campgroundIds: string[],
): Promise<ParkLookup> {
  const parks = new Map<string, ParkNameRow>();
  const publicIds = new Set<string>();
  if (campgroundIds.length === 0) return { parks, publicIds };

  const guestParks = await handleDbResponse(
    supabase
      .from("v_campgrounds")
      .select("id, name, currency")
      .in("id", campgroundIds),
  );
  if (guestParks.success) {
    for (const row of guestParks.data as ParkNameRow[]) {
      parks.set(row.id, row);
      publicIds.add(row.id);
    }
  }

  const missing = campgroundIds.filter((id) => !parks.has(id));
  if (missing.length === 0) return { parks, publicIds };

  // Inactive owned / support-visible parks are absent from v_campgrounds.
  // Names may still render; guest detail/book routes 404 for inactive parks.
  const managed = await handleDbResponse(
    supabase.from("campgrounds").select("id, name, currency").in("id", missing),
  );
  if (managed.success) {
    for (const row of managed.data as ParkNameRow[]) {
      parks.set(row.id, row);
    }
  }

  return { parks, publicIds };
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
    const droppedIds: string[] = [];
    for (const raw of result.data) {
      const row = parseMyBookingListRow(raw);
      if (row) {
        parsed.push(row);
      } else {
        droppedIds.push(bookingIdFromRaw(raw) ?? "unknown");
      }
    }

    if (droppedIds.length > 0) {
      console.error("listMyBookings: unparseable booking rows", {
        dropped: droppedIds.length,
        ids: droppedIds,
      });
      return handleUnexpectedError(
        new Error("listMyBookings: unparseable booking rows"),
      );
    }

    // Inactive parks hide the site embed, so campground_id is missing until
    // this caller-only lookup fills it for the booking message action.
    if (parsed.some((row) => row.campgroundId == null)) {
      const linked = await supabase.rpc("list_my_booking_parks");
      if (!linked.error && Array.isArray(linked.data)) {
        const byBooking = new Map<
          string,
          { campgroundId: string; name: string | null; currency: string | null }
        >();
        for (const raw of linked.data) {
          if (typeof raw !== "object" || raw === null) continue;
          const row = raw as Record<string, unknown>;
          const bookingId =
            typeof row.booking_id === "string" && isUuid(row.booking_id)
              ? row.booking_id
              : null;
          const campgroundId =
            typeof row.campground_id === "string" && isUuid(row.campground_id)
              ? row.campground_id
              : null;
          if (!bookingId || !campgroundId) continue;
          byBooking.set(bookingId, {
            campgroundId,
            name:
              typeof row.campground_name === "string" &&
              row.campground_name.trim() !== ""
                ? row.campground_name.trim()
                : null,
            currency:
              typeof row.currency === "string" && row.currency.trim() !== ""
                ? row.currency.trim()
                : null,
          });
        }
        for (let i = 0; i < parsed.length; i += 1) {
          const row = parsed[i];
          if (!row || row.campgroundId != null) continue;
          const park = byBooking.get(row.id);
          if (!park) continue;
          parsed[i] = {
            ...row,
            campgroundId: park.campgroundId,
            campgroundName: park.name,
            currency: park.currency,
          };
        }
      }
    }

    const campgroundIds = [
      ...new Set(
        parsed
          .map((row) => row.campgroundId)
          .filter((id): id is string => id != null),
      ),
    ];
    const { parks, publicIds } = await loadParkNames(supabase, campgroundIds);

    return resultSuccess(
      parsed.map((row) => {
        if (!row.campgroundId) return row;
        const park = parks.get(row.campgroundId);
        if (!park) return row;
        return {
          ...row,
          campgroundName: park.name,
          currency: park.currency,
          campgroundPublic: publicIds.has(row.campgroundId),
        };
      }),
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
