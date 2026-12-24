import "server-only";

import { BOOKING_GUEST_SELECT } from "@/data/bookings/guest-columns";
import { parseBookingCancellationRow } from "@/lib/bookings/cancel-confirmed";
import {
  isMissingParkOpsListRpc,
  parseParkOpsBookingRow,
  type ParkOpsBookingListItem,
} from "@/lib/park-ops-bookings";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import {
  handleDbResponse,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

const LIST_PAGE_SIZE = 1000;
const LIST_MAX_PAGES = 50;
const SITE_ID_CHUNK = 100;

const PARK_OPS_BOOKINGS_SELECT = `${BOOKING_GUEST_SELECT}, booking_statuses(name), sites(id, name, campground_id)`;

type SiteIdRow = { id: string; name: string | null };
type ProfileContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  deleted_at: string | null;
};
type PricingSnapshotRow = {
  id: string;
  pricing_rules_snapshot: unknown;
};

function bookingIdFromRaw(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return "unknown";
  const id = (raw as { id?: unknown }).id;
  return typeof id === "string" ? id : "unknown";
}

function unwrapEmbed<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

function collectParsed(
  rows: unknown[],
  parsed: ParkOpsBookingListItem[],
  droppedIds: string[],
): void {
  for (const raw of rows) {
    const row = parseParkOpsBookingRow(raw);
    if (row) parsed.push(row);
    else droppedIds.push(bookingIdFromRaw(raw));
  }
}

async function listViaRpc(
  campgroundId: string,
): Promise<
  | { kind: "ok"; rows: unknown[] }
  | { kind: "missing" }
  | { kind: "error"; result: ActionResult<never> }
> {
  const supabase = await createClient();
  const rows: unknown[] = [];

  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const from = page * LIST_PAGE_SIZE;
    const to = from + LIST_PAGE_SIZE - 1;
    const { data, error } = await supabase
      .rpc("list_campground_bookings_for_ops", {
        p_campground_id: campgroundId,
      })
      .range(from, to);

    if (error) {
      if (page === 0 && isMissingParkOpsListRpc(error)) {
        return { kind: "missing" };
      }
      return { kind: "error", result: mapPostgrestError(error) };
    }

    const pageRows = Array.isArray(data) ? data : [];
    rows.push(...pageRows);
    if (pageRows.length < LIST_PAGE_SIZE) break;
  }

  return { kind: "ok", rows };
}

async function listViaRls(
  campgroundId: string,
): Promise<ActionResult<unknown[]>> {
  const supabase = await createClient();
  const sitesResult = await handleDbResponse(
    supabase
      .from("sites")
      .select("id, name")
      .eq("campground_id", campgroundId),
  );
  if (!sitesResult.success) return sitesResult;

  const sites = sitesResult.data as SiteIdRow[];
  const siteIds = sites.map((site) => site.id);
  if (siteIds.length === 0) return resultSuccess([]);

  const bookingRows: Record<string, unknown>[] = [];
  for (let i = 0; i < siteIds.length; i += SITE_ID_CHUNK) {
    const chunk = siteIds.slice(i, i + SITE_ID_CHUNK);
    for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
      const from = page * LIST_PAGE_SIZE;
      const to = from + LIST_PAGE_SIZE - 1;
      const bookingsResult = await handleDbResponse(
        supabase
          .from("bookings")
          .select(PARK_OPS_BOOKINGS_SELECT)
          .in("site_id", chunk)
          .order("check_in", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
      );
      if (!bookingsResult.success) return bookingsResult;
      const pageRows = bookingsResult.data as unknown as Record<
        string,
        unknown
      >[];
      bookingRows.push(...pageRows);
      if (pageRows.length < LIST_PAGE_SIZE) break;
    }
  }

  const userIds = [
    ...new Set(
      bookingRows
        .map((row) => row.user_id)
        .filter((id): id is string => typeof id === "string"),
    ),
  ];
  const bookingIds = bookingRows
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string");

  const contacts = new Map<string, ProfileContactRow>();
  const snapshots = new Map<string, unknown>();

  if (userIds.length > 0 || bookingIds.length > 0) {
    const admin = getSupabaseAdmin();
    if (userIds.length > 0) {
      for (let i = 0; i < userIds.length; i += SITE_ID_CHUNK) {
        const chunk = userIds.slice(i, i + SITE_ID_CHUNK);
        const profilesResult = await handleDbResponse(
          admin
            .from("profiles")
            .select("id, full_name, email, deleted_at")
            .in("id", chunk),
        );
        if (!profilesResult.success) return profilesResult;
        for (const profile of profilesResult.data as ProfileContactRow[]) {
          contacts.set(profile.id, profile);
        }
      }
    }
    if (bookingIds.length > 0) {
      for (let i = 0; i < bookingIds.length; i += SITE_ID_CHUNK) {
        const chunk = bookingIds.slice(i, i + SITE_ID_CHUNK);
        const snapshotResult = await handleDbResponse(
          admin
            .from("bookings")
            .select("id, pricing_rules_snapshot")
            .in("id", chunk),
        );
        if (!snapshotResult.success) return snapshotResult;
        for (const row of snapshotResult.data as PricingSnapshotRow[]) {
          snapshots.set(row.id, row.pricing_rules_snapshot);
        }
      }
    }
  }

  const mapped = bookingRows.map((row) => {
    const statusEmbed = unwrapEmbed(
      row.booking_statuses as
        | { name?: unknown }
        | { name?: unknown }[]
        | null,
    );
    const siteEmbed = unwrapEmbed(
      row.sites as
        | { name?: unknown; campground_id?: unknown }
        | { name?: unknown; campground_id?: unknown }[]
        | null,
    );
    const userId = typeof row.user_id === "string" ? row.user_id : "";
    const contact = contacts.get(userId);
    const deleted = contact?.deleted_at != null;
    const bookingId = typeof row.id === "string" ? row.id : "";
    return {
      ...row,
      status_name: statusEmbed?.name,
      site_name: typeof siteEmbed?.name === "string" ? siteEmbed.name : null,
      pricing_rules_snapshot: snapshots.get(bookingId) ?? null,
      guest_full_name: deleted ? null : (contact?.full_name ?? null),
      guest_email: deleted ? null : (contact?.email ?? null),
      guest_deleted: deleted,
    };
  });

  return resultSuccess(mapped);
}

/**
 * Park-ops bookings for one campground. Server gate is `requireParkOps`.
 * Prefer the DEFINER list RPC (guest contact stays off profiles SELECT).
 * If that function is not migrated yet, read bookings through RLS and load
 * guest name/email with the service role after the park-ops check.
 */
export async function listCampgroundBookings(
  campgroundId: string,
): Promise<ActionResult<ParkOpsBookingListItem[]>> {
  try {
    const access = await requireParkOps({ campgroundId });
    if (!access.success) {
      return access;
    }

    const rpc = await listViaRpc(campgroundId);
    let rawRows: unknown[];
    if (rpc.kind === "ok") {
      rawRows = rpc.rows;
    } else if (rpc.kind === "missing") {
      const fallback = await listViaRls(campgroundId);
      if (!fallback.success) return fallback;
      rawRows = fallback.data;
    } else {
      return rpc.result;
    }

    const parsed: ParkOpsBookingListItem[] = [];
    const droppedIds: string[] = [];
    collectParsed(rawRows, parsed, droppedIds);

    if (droppedIds.length > 0) {
      console.error("listCampgroundBookings: unparseable booking rows", {
        dropped: droppedIds.length,
        ids: droppedIds,
      });
      return handleUnexpectedError(
        new Error("listCampgroundBookings: unparseable booking rows"),
      );
    }

    const cancelledIds = parsed
      .filter((row) => row.status === "cancelled")
      .map((row) => row.id);
    if (cancelledIds.length > 0) {
      const supabase = await createClient();
      const cancelResult = await handleDbResponse(
        supabase
          .from("booking_cancellations")
          .select("booking_id, actor_role, reason, created_at")
          .eq("campground_id", campgroundId)
          .in("booking_id", cancelledIds),
      );
      if (cancelResult.success) {
        const byBooking = new Map<
          string,
          NonNullable<ParkOpsBookingListItem["cancellation"]>
        >();
        for (const raw of cancelResult.data) {
          const parsedCancel = parseBookingCancellationRow(raw);
          if (parsedCancel) {
            byBooking.set(parsedCancel.bookingId, parsedCancel.cancellation);
          }
        }
        for (let i = 0; i < parsed.length; i += 1) {
          const row = parsed[i];
          if (!row) continue;
          parsed[i] = {
            ...row,
            cancellation: byBooking.get(row.id) ?? null,
          };
        }
      } else {
        console.warn("listCampgroundBookings: cancellation audit unavailable", {
          errorCode: cancelResult.errorCode,
        });
      }
    }

    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
