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
  parseSeasonDates,
  parseSeasonName,
  parseSeasonRateAmount,
  parseSiteStayMode,
} from "@/lib/seasonal";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { createClient } from "@/lib/supabase/server";

function revalidateSeasonal(campgroundId: string) {
  revalidateLocalizedPath(routes.platformAdmin.campgroundSeasonal(campgroundId));
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(campgroundId));
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId), "layout");
}

function revalidateRenewalViews(campgroundId: string) {
  revalidateSeasonal(campgroundId);
  revalidateLocalizedPath(routes.platformAdmin.campgroundBookings(campgroundId));
  revalidateLocalizedPath(routes.profileBookings());
}

type RolloverSkipOutcome =
  | "missing_rate"
  | "conflict"
  | "site_not_seasonal"
  | "already_held";

function countRolloverSkips(rows: unknown): Record<RolloverSkipOutcome, number> {
  const skipped = {
    missing_rate: 0,
    conflict: 0,
    site_not_seasonal: 0,
    already_held: 0,
  };
  if (!Array.isArray(rows)) return skipped;
  for (const row of rows) {
    if (!row || typeof row !== "object" || !("outcome" in row)) continue;
    const outcome = (row as { outcome?: unknown }).outcome;
    if (
      outcome === "missing_rate" ||
      outcome === "conflict" ||
      outcome === "site_not_seasonal" ||
      outcome === "already_held"
    ) {
      skipped[outcome] += 1;
    }
  }
  return skipped;
}

async function requireSeasonPark(campgroundId: string) {
  if (!isUuid(campgroundId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campgroundId",
    });
  }
  return requireParkOps({ campgroundId });
}

async function requireSeasonOnPark(
  supabase: Awaited<ReturnType<typeof createClient>>,
  campgroundId: string,
  seasonId: string,
) {
  const { data, error } = await supabase
    .from("campground_seasons")
    .select("id")
    .eq("id", seasonId)
    .eq("campground_id", campgroundId)
    .maybeSingle();
  if (error) return mapPostgrestError(error);
  if (!data) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "seasonId",
    });
  }
  return null;
}

export async function setSiteStayModeAction(input: {
  campgroundId: string;
  siteId: string;
  stayMode: string;
}): Promise<ActionResult> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  if (!isUuid(input.siteId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, { field: "siteId" });
  }
  const stayMode = parseSiteStayMode(input.stayMode);
  if (!stayMode) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "stayMode",
    });
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("sites")
      .update({ stay_mode: stayMode })
      .eq("id", input.siteId)
      .eq("campground_id", input.campgroundId)
      .select("id")
      .maybeSingle();
    if (error) return mapPostgrestError(error);
    if (!data) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, { field: "siteId" });
    }
    revalidateSeasonal(input.campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function saveCampgroundSeasonAction(input: {
  campgroundId: string;
  seasonId?: string;
  name: string;
  startDate: string;
  endDate: string;
  renewalDeadline: string;
  active: boolean;
}): Promise<ActionResult<{ seasonId: string }>> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  const name = parseSeasonName(input.name);
  const dates = parseSeasonDates({
    startDate: input.startDate,
    endDate: input.endDate,
    renewalDeadline: input.renewalDeadline,
  });
  if (!name || !dates) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "season",
    });
  }
  if (input.seasonId && !isUuid(input.seasonId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "seasonId",
    });
  }
  try {
    const supabase = await createClient();
    const payload = {
      campground_id: input.campgroundId,
      name,
      start_date: dates.startDate,
      end_date: dates.endDate,
      renewal_deadline: dates.renewalDeadline,
      active: input.active,
    };
    const query = input.seasonId
      ? supabase
          .from("campground_seasons")
          .update(payload)
          .eq("id", input.seasonId)
          .eq("campground_id", input.campgroundId)
          .select("id")
          .single()
      : supabase.from("campground_seasons").insert(payload).select("id").single();
    const { data, error } = await query;
    if (error) return mapPostgrestError(error);
    revalidateSeasonal(input.campgroundId);
    return resultSuccess({ seasonId: String(data.id) });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function saveSeasonTypeRateAction(input: {
  campgroundId: string;
  seasonId: string;
  siteTypeId: number;
  amount: string;
}): Promise<ActionResult> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  const amount = parseSeasonRateAmount(input.amount);
  if (!isUuid(input.seasonId) || amount == null || !Number.isInteger(input.siteTypeId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, { field: "rate" });
  }
  try {
    const supabase = await createClient();
    const missing = await requireSeasonOnPark(
      supabase,
      input.campgroundId,
      input.seasonId,
    );
    if (missing) return missing;
    const { error } = await supabase.from("campground_season_site_type_rates").upsert(
      {
        season_id: input.seasonId,
        site_type_id: input.siteTypeId,
        amount,
      },
      { onConflict: "season_id,site_type_id" },
    );
    if (error) return mapPostgrestError(error);
    revalidateSeasonal(input.campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function saveSeasonSiteRateAction(input: {
  campgroundId: string;
  seasonId: string;
  siteId: string;
  amount: string;
}): Promise<ActionResult> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  if (!isUuid(input.seasonId) || !isUuid(input.siteId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, { field: "rate" });
  }
  try {
    const supabase = await createClient();
    const missing = await requireSeasonOnPark(
      supabase,
      input.campgroundId,
      input.seasonId,
    );
    if (missing) return missing;
    if (input.amount.trim() === "") {
      const { error } = await supabase
        .from("campground_season_site_rates")
        .delete()
        .eq("season_id", input.seasonId)
        .eq("site_id", input.siteId);
      if (error) return mapPostgrestError(error);
    } else {
      const amount = parseSeasonRateAmount(input.amount);
      if (amount == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, { field: "rate" });
      }
      const { error } = await supabase.from("campground_season_site_rates").upsert(
        {
          season_id: input.seasonId,
          site_id: input.siteId,
          amount,
        },
        { onConflict: "season_id,site_id" },
      );
      if (error) return mapPostgrestError(error);
    }
    revalidateSeasonal(input.campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function rolloverSeasonalRenewalsAction(input: {
  campgroundId: string;
  seasonId: string;
}): Promise<
  ActionResult<{
    held: number;
    sources: number;
    skipped: Record<RolloverSkipOutcome, number>;
  }>
> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  if (!isUuid(input.seasonId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "seasonId",
    });
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("rollover_seasonal_renewals", {
      p_campground_id: input.campgroundId,
      p_target_season_id: input.seasonId,
    });
    if (error) return mapPostgrestError(error);
    const rows = Array.isArray(data) ? data : [];
    const held = rows.filter((row) => row.outcome === "held").length;
    revalidateRenewalViews(input.campgroundId);
    return resultSuccess({
      held,
      sources: rows.length,
      skipped: countRolloverSkips(rows),
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function confirmSeasonalRenewalAction(input: {
  campgroundId: string;
  bookingId: string;
}): Promise<ActionResult> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  if (!isUuid(input.bookingId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "bookingId",
    });
  }
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("confirm_seasonal_renewal", {
      p_booking_id: input.bookingId,
    });
    if (error) return mapPostgrestError(error);
    revalidateRenewalViews(input.campgroundId);
    const { after } = await import("next/server");
    after(async () => {
      const { notifyConfirmedBooking } = await import(
        "@/lib/bookings/notify-confirmed-booking"
      );
      await notifyConfirmedBooking({ bookingId: input.bookingId });
    });
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function releaseSeasonalRenewalAction(input: {
  campgroundId: string;
  bookingId: string;
}): Promise<ActionResult> {
  const auth = await requireSeasonPark(input.campgroundId);
  if (!auth.success) return auth;
  if (!isUuid(input.bookingId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "bookingId",
    });
  }
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("release_seasonal_renewal", {
      p_booking_id: input.bookingId,
    });
    if (error) return mapPostgrestError(error);
    revalidateRenewalViews(input.campgroundId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
