import "server-only";

import { parseBookingCancellationRow } from "@/lib/bookings/cancel-confirmed";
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
  "id, user_id, site_id, check_in, check_out, nights, total_price, status_id, hold_expires_at, pending_since, guest_count, adult_count, child_ages, age_bands_snapshot, pet_count, pet_fee_snapshot, stay_type, season_id, payment_mode, plan_code, deposit_amount, amount_due_at_park, paid_at_park_at, deposit_refund_due, created_at, updated_at, booking_statuses(name), sites(id, name, campground_id)";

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
    supabase
      .from("campgrounds")
      .select("id, name, currency")
      .in("id", missing),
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

    const timezones = new Map<string, string>();
    if (campgroundIds.length > 0) {
      const tzResult = await handleDbResponse(
        supabase
          .from("campgrounds")
          .select("id, timezone")
          .in("id", campgroundIds),
      );
      if (tzResult.success) {
        for (const row of tzResult.data as { id: string; timezone: string | null }[]) {
          if (typeof row.timezone === "string" && row.timezone.trim() !== "") {
            timezones.set(row.id, row.timezone.trim());
          }
        }
      }
    }

    const cancelledIds = parsed
      .filter((row) => row.status === "cancelled")
      .map((row) => row.id);
    const cancellations = new Map<
      string,
      NonNullable<MyBookingListItem["cancellation"]>
    >();
    if (cancelledIds.length > 0) {
      const cancelResult = await handleDbResponse(
        supabase
          .from("booking_cancellations")
          .select("booking_id, actor_role, reason, created_at")
          .in("booking_id", cancelledIds),
      );
      if (cancelResult.success) {
        for (const raw of cancelResult.data) {
          const parsedCancel = parseBookingCancellationRow(raw);
          if (parsedCancel) {
            cancellations.set(parsedCancel.bookingId, parsedCancel.cancellation);
          }
        }
      } else {
        console.warn("listMyBookings: cancellation audit unavailable", {
          errorCode: cancelResult.errorCode,
        });
      }
    }

    return resultSuccess(
      parsed.map((row) => {
        const withCancel = {
          ...row,
          cancellation: cancellations.get(row.id) ?? null,
        };
        if (!row.campgroundId) return withCancel;
        const park = parks.get(row.campgroundId);
        return {
          ...withCancel,
          campgroundName: park?.name ?? withCancel.campgroundName,
          currency: park?.currency ?? withCancel.currency,
          campgroundPublic: park
            ? publicIds.has(row.campgroundId)
            : withCancel.campgroundPublic,
          parkTimezone: timezones.get(row.campgroundId) ?? null,
        };
      }),
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
