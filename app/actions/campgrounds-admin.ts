"use server";

import { CAMPGROUND_PROVINCES_CACHE_TAG } from "@/data/campgrounds/get-campgrounds";
import { CampgroundCreateUpdateInput } from "@/entities/campground_create_update_input";
import { redirect } from "@/i18n/navigation";
import {
  normalizeCommissionInput,
  parseCampgroundCommissionGuardError,
} from "@/lib/campground-commission";
import {
  CAMPGROUND_CURRENCY_LOCKED_FIELD,
  parseCampgroundCurrencyLockError,
} from "@/lib/campground-currency-lock";
import {
  GUEST_PRICE_CURRENCY,
  parseGuestPriceCurrency,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  DEFAULT_COUNTRY_CODE,
  parseCountryCode,
  countryDefaultCurrency,
  isValidPostalCode,
  normalizePostalCode,
  resolveRegionCode,
  type CountryCode,
} from "@/lib/countries";
import { ActionResult, DbErrorCode, resultError, resultSuccess } from "@/lib/errors";
import { CommonErrorCode } from "@/lib/errors/common";
import { isUuid } from "@/lib/is-uuid";
import { campgroundNumericOverflowField } from "@/lib/campground-write-overflow";
import {
  isOwnerPlanCode,
  isParkPaymentMode,
} from "@/lib/owner-plans";
import {
  parsePetFeeModeInput,
  resolvePetFeeAmountWrite,
  type PetFeeMode,
} from "@/lib/pet-fees";
import {
  OPERATOR_FALLBACK_TIME_ZONE,
  resolveParkTimeZoneWrite,
} from "@/lib/park-timezone";
import { campgroundMediaPathPrefix } from "@/lib/park-media";
import { removeParkMediaByPrefix } from "@/lib/park-media-storage";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { toSafeHttpUrl } from "@/lib/safe-http-url";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import {
  handleDbNoData,
  handleDbResponse,
  handleDbSingle,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { getLocale } from "next-intl/server";

/**
 * Map campground insert/update PostgREST errors → field ActionResults.
 * Order: currency lock → commission DETAIL/prefix → numeric overflow (22003)
 * → generic mapPostgrestError.
 *
 * At `commission_value numeric(8,2)`, values above COMMISSION_FIXED_MAX fail as
 * 22003 during type conversion *before* the fixed-max trigger branch runs; that
 * branch is for future column widening. Postgres also silently rounds extra
 * fraction digits (`12.345` → `12.35`); the app rejects them in
 * normalizeCommissionInput.
 */
function isMissingTimezoneColumn(error: PostgrestError): boolean {
  const text = `${error.message} ${error.details ?? ""}`;
  return (
    /timezone/i.test(text) &&
    (/could not find/i.test(text) ||
      /does not exist/i.test(text) ||
      error.code === "PGRST204")
  );
}

function mapCampgroundWriteError(
  error: PostgrestError,
  wrote: { petFeeAmount: boolean; commissionValue: boolean },
): ActionResult<never> {
  if (error.code === "23514") {
    const lockReason = parseCampgroundCurrencyLockError({
      message: error.message,
      details: error.details,
    });
    if (lockReason) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: CAMPGROUND_CURRENCY_LOCKED_FIELD,
        reason: `currency_locked_${lockReason}`,
      });
    }
    if (/campgrounds_pet_fee_amount_chk/i.test(error.message)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.pet_fee_amount",
      });
    }
    if (/campgrounds_pet_fee_mode_chk/i.test(error.message)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.pet_fee_mode",
      });
    }
    if (/campgrounds_timezone_chk/i.test(error.message)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.timezone",
      });
    }
  }

  if (isMissingTimezoneColumn(error)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.timezone",
      reason: "timezone_unavailable",
    });
  }

  const commissionGuard = parseCampgroundCommissionGuardError({
    message: error.message,
    details: error.details,
  });
  if (commissionGuard) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: commissionGuard.field,
      reason: commissionGuard.reason,
    });
  }

  // Postgres "numeric field overflow" (any numeric(p,s) overflow — not integer
  // out of range). The message does not name the column. commission_value and
  // pet_fee_amount are both numeric(8,2), so attribute the error only when
  // exactly one of those columns was in the write payload.
  if (
    error.code === "22003" &&
    /numeric field overflow/i.test(error.message)
  ) {
    const field = campgroundNumericOverflowField(wrote);
    if (field) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field,
        reason: "value_out_of_range",
      });
    }
  }

  return mapPostgrestError(error);
}

function normalizeListingCountryInput(
  country: string | null | undefined,
  options: { defaultIfMissing: boolean },
): ActionResult<CountryCode> {
  if (country == null || country.trim() === "") {
    if (options.defaultIfMissing) {
      return { success: true, data: DEFAULT_COUNTRY_CODE };
    }
    return resultError(CommonErrorCode.COMMON_MISSING_FIELD, {
      field: "campground.country",
    });
  }
  const parsed = parseCountryCode(country);
  if (!parsed) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.country",
    });
  }
  return { success: true, data: parsed };
}

function normalizeListingPostalInput(
  country: CountryCode,
  postal: string | null | undefined,
): ActionResult<string | null> {
  const trimmed = postal?.trim() ?? "";
  if (!trimmed) {
    return { success: true, data: null };
  }
  const normalized = normalizePostalCode(country, trimmed);
  if (!normalized || !isValidPostalCode(country, normalized)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.postal",
    });
  }
  return { success: true, data: normalized };
}

function normalizeListingRegionInput(
  country: CountryCode,
  province: string | null | undefined,
): ActionResult<string | null> {
  const trimmed = province?.trim() ?? "";
  if (!trimmed) {
    return { success: true, data: null };
  }
  const code = resolveRegionCode(country, trimmed);
  if (!code) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.province",
    });
  }
  return { success: true, data: code };
}

function normalizeWebsiteInput(
  website: string | null | undefined,
): ActionResult<string | null> {
  const trimmed = website?.trim() ?? "";
  if (!trimmed) {
    return { success: true, data: null };
  }
  // Safety check only — persist the trimmed original (not url.toString()).
  if (!toSafeHttpUrl(trimmed)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.website",
    });
  }
  return { success: true, data: trimmed };
}

/**
 * Validate listing currency. Create may omit → the listing country's default
 * (CAD when country is omitted); update / explicit junk → error
 * (never silently rewrite an existing park to CAD — #51).
 */
function normalizeListingCurrencyInput(
  currency: string | undefined | null,
  options: {
    defaultIfMissing: boolean;
    defaultCurrency?: GuestPriceCurrency;
  },
): ActionResult<GuestPriceCurrency> {
  if (currency == null || String(currency).trim() === "") {
    if (options.defaultIfMissing) {
      return resultSuccess(options.defaultCurrency ?? GUEST_PRICE_CURRENCY);
    }
    return resultError(CommonErrorCode.COMMON_MISSING_FIELD, {
      field: "campground.currency",
    });
  }
  const parsed = parseGuestPriceCurrency(currency);
  if (!parsed) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.currency",
    });
  }
  return resultSuccess(parsed);
}

function normalizeTimeZoneWrite(
  timezone: unknown,
  options: { defaultIfMissing: boolean },
): ActionResult<string> {
  const parsed = resolveParkTimeZoneWrite(timezone, options);
  if (parsed == null) {
    return resultError(
      timezone == null ||
        (typeof timezone === "string" && timezone.trim() === "")
        ? CommonErrorCode.COMMON_MISSING_FIELD
        : CommonErrorCode.COMMON_INVALID_FIELD,
      { field: "campground.timezone" },
    );
  }
  return resultSuccess(parsed);
}

function normalizePetFeeWrite(
  input: Pick<CampgroundCreateUpdateInput, "pet_fee_amount" | "pet_fee_mode">,
  options: { defaultIfMissing: boolean },
): ActionResult<{ pet_fee_amount: number; pet_fee_mode: PetFeeMode }> {
  const amount = resolvePetFeeAmountWrite(input.pet_fee_amount, options);
  if (amount == null) {
    return resultError(
      input.pet_fee_amount == null && !options.defaultIfMissing
        ? CommonErrorCode.COMMON_MISSING_FIELD
        : CommonErrorCode.COMMON_INVALID_FIELD,
      { field: "campground.pet_fee_amount" },
    );
  }
  const mode = parsePetFeeModeInput(input.pet_fee_mode);
  if (mode == null) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.pet_fee_mode",
    });
  }
  return resultSuccess({ pet_fee_amount: amount, pet_fee_mode: mode });
}

function revalidateCampgroundPublicAndAdmin(id: string) {
  revalidateLocalizedPath(routes.home());
  revalidateLocalizedPath(routes.campgroundDetail(id));
  revalidateLocalizedPath(routes.platformAdmin.root());
  revalidateLocalizedPath(routes.platformAdmin.campgrounds());
  // Layout covers occupancy, bookings, pet fees, age bands, and edit.
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(id), "layout");
  revalidateLocalizedPath(routes.platformAdmin.campgroundEdit(id));
  revalidateTag(CAMPGROUND_PROVINCES_CACHE_TAG, "max");
}

async function resolveCommissionTypeName(
  supabase: SupabaseClient,
  typeId: number | null | undefined,
): Promise<ActionResult<string | null>> {
  if (typeId == null) {
    return resultSuccess(null);
  }
  if (!Number.isInteger(typeId) || typeId < 1) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.commission_type_id",
    });
  }

  const result = await handleDbSingle(
    supabase
      .from("commission_types")
      .select("name")
      .eq("id", typeId)
      .single(),
  );

  if (!result.success) {
    if (result.errorCode === DbErrorCode.DB_NOT_FOUND) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground.commission_type_id",
      });
    }
    return result;
  }

  const name = String(result.data.name ?? "").trim().toLowerCase();
  if (!name) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground.commission_type_id",
    });
  }
  return resultSuccess(name);
}

async function normalizeCommissionWrite(
  supabase: SupabaseClient,
  input: Pick<
    CampgroundCreateUpdateInput,
    "commission_type_id" | "commission_value"
  >,
): Promise<
  ActionResult<{ commission_type_id: number | null; commission_value: number }>
> {
  const typeResult = await resolveCommissionTypeName(
    supabase,
    input.commission_type_id,
  );
  if (!typeResult.success) {
    return typeResult;
  }

  const normalized = normalizeCommissionInput({
    commission_type_id: input.commission_type_id,
    commission_value: input.commission_value,
    typeName: typeResult.data,
  });
  if (!normalized.ok) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field:
        normalized.field === "commission_type_id"
          ? "campground.commission_type_id"
          : "campground.commission_value",
      reason: normalized.reason,
    });
  }
  return resultSuccess(normalized.data);
}

async function changeCampgroundStatus(
  id: string,
  activeFlagToSet: boolean,
): Promise<ActionResult> {
  // Hugo E1: activate/inactivate is platform_admin-only (not owner/admin).
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const supabase = await createClient();

    // Explicit columns only — bare `.select()` is `select=*`, which needs
    // commission_* and fails after authenticated lost table-level SELECT.
    const result = await handleDbSingle(
      supabase
        .from("campgrounds")
        .update({ active: activeFlagToSet })
        .eq("id", id)
        .select("id, active")
        .single(),
    );

    if (!result.success) {
      return result;
    }

    revalidateCampgroundPublicAndAdmin(id);
    return { success: true, data: undefined };
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function inactivateCampgroundAction(
  id: string,
): Promise<ActionResult> {
  return changeCampgroundStatus(id, false);
}

export async function activateCampgroundAction(
  id: string,
): Promise<ActionResult> {
  return changeCampgroundStatus(id, true);
}

export async function updateCampgroundAction(
  input: CampgroundCreateUpdateInput,
): Promise<ActionResult> {
  try {
    if (!input.id) {
      return resultError(CommonErrorCode.COMMON_MISSING_FIELD, { field: "id" });
    }

    const auth = await requireParkOps({ campgroundId: input.id });
    if (!auth.success) {
      return auth;
    }

    const websiteResult = normalizeWebsiteInput(input.website);
    if (!websiteResult.success) {
      return websiteResult;
    }
    const countryResult = normalizeListingCountryInput(input.country, {
      defaultIfMissing: false,
    });
    if (!countryResult.success) {
      return countryResult;
    }
    const regionResult = normalizeListingRegionInput(
      countryResult.data,
      input.province,
    );
    if (!regionResult.success) {
      return regionResult;
    }
    const postalResult = normalizeListingPostalInput(
      countryResult.data,
      input.postal,
    );
    if (!postalResult.success) {
      return postalResult;
    }
    const currencyResult = normalizeListingCurrencyInput(input.currency, {
      defaultIfMissing: false,
    });
    if (!currencyResult.success) {
      return currencyResult;
    }
    const petFeeProvided =
      input.pet_fee_amount != null || input.pet_fee_mode != null;
    const petFeeResult = petFeeProvided
      ? normalizePetFeeWrite(input, { defaultIfMissing: false })
      : null;
    if (petFeeResult && !petFeeResult.success) {
      return petFeeResult;
    }
    const timeZoneResult = normalizeTimeZoneWrite(input.timezone, {
      defaultIfMissing: false,
    });
    if (!timeZoneResult.success) {
      return timeZoneResult;
    }

    const supabase = await createClient();

    // Build the geography point in WKT format (Well-Known Text)
    // Format: POINT(longitude latitude)
    // SRID 4326 = WGS 84 (standard for GPS coordinates)
    const locationWKT = `POINT(${input.location.lng} ${input.location.lat})`;

    // Currency lock is enforced by DB trigger (campground_currency_lock_reason);
    // map 23514 + DETAIL → clear ActionResult. No TS pre-check (#52 review).
    // .select().single() so RLS-filtered 0-row updates surface as errors
    // instead of handleDbNoData fake-success + redirect.
    // Explicit select columns only — never bare select=* (commission_* grants).
    const updatePayload: Record<string, unknown> = {
      name: input.name,
      description: input.description || null,
      address: input.address || null,
      city: input.city || null,
      province: regionResult.data,
      country: countryResult.data,
      postal_code: postalResult.data,
      currency: currencyResult.data,
      website: websiteResult.data,
      phone: input.phone || null,
      timezone: timeZoneResult.data,
      updated_at: new Date().toISOString(),

      // This is the important part: convert to geography type
      location: `SRID=4326;${locationWKT}`,
    };

    if (typeof input.same_day_turnover === "boolean") {
      updatePayload.same_day_turnover = input.same_day_turnover;
    }

    if (petFeeResult?.success) {
      updatePayload.pet_fee_amount = petFeeResult.data.pet_fee_amount;
      updatePayload.pet_fee_mode = petFeeResult.data.pet_fee_mode;
    }

    // Platform-only: owner reassignment + commission. Park ops omit those cols.
    if (auth.data.isPlatformAdmin) {
      const commissionResult = await normalizeCommissionWrite(supabase, input);
      if (!commissionResult.success) {
        return commissionResult;
      }
      updatePayload.owner_id = input.owner_id;
      updatePayload.commission_type_id =
        commissionResult.data.commission_type_id;
      updatePayload.commission_value = commissionResult.data.commission_value;
      if (input.plan_code != null) {
        if (!isOwnerPlanCode(input.plan_code)) {
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "campground.plan_code",
          });
        }
        updatePayload.plan_code = input.plan_code;
      }
      if (input.payment_mode != null) {
        if (!isParkPaymentMode(input.payment_mode)) {
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "campground.payment_mode",
          });
        }
        updatePayload.payment_mode = input.payment_mode;
      }
    }

    let { data: updated, error: updateError } = await supabase
      .from("campgrounds")
      .update(updatePayload)
      .eq("id", input.id)
      .select("id")
      .single();

    // TODO: remove after 20261224050000_campground_timezone.sql is applied.
    // Shared DB has no timezone column until then. A non-default timezone
    // must fail clearly. The default zone can still omit the missing column
    // so other park settings save; that fallback must be deleted after migrate.
    if (
      updateError &&
      isMissingTimezoneColumn(updateError) &&
      timeZoneResult.data === OPERATOR_FALLBACK_TIME_ZONE
    ) {
      const withoutTimeZone = { ...updatePayload };
      delete withoutTimeZone.timezone;
      const retry = await supabase
        .from("campgrounds")
        .update(withoutTimeZone)
        .eq("id", input.id)
        .select("id")
        .single();
      updated = retry.data;
      updateError = retry.error;
    }

    if (updateError) {
      return mapCampgroundWriteError(updateError, {
        petFeeAmount: Boolean(petFeeResult?.success),
        commissionValue: auth.data.isPlatformAdmin,
      });
    }

    if (!updated) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    revalidateCampgroundPublicAndAdmin(input.id);
  } catch (err) {
    return handleUnexpectedError(err);
  }

  const locale = await getLocale();
  return redirect({
    href: routes.platformAdmin.campgroundView(input.id),
    locale,
  });
}

export async function createCampgroundAction(
  input: CampgroundCreateUpdateInput,
): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  let newCampgroundId;

  try {
    const websiteResult = normalizeWebsiteInput(input.website);
    if (!websiteResult.success) {
      return websiteResult;
    }
    const countryResult = normalizeListingCountryInput(input.country, {
      defaultIfMissing: true,
    });
    if (!countryResult.success) {
      return countryResult;
    }
    const regionResult = normalizeListingRegionInput(
      countryResult.data,
      input.province,
    );
    if (!regionResult.success) {
      return regionResult;
    }
    const postalResult = normalizeListingPostalInput(
      countryResult.data,
      input.postal,
    );
    if (!postalResult.success) {
      return postalResult;
    }
    const currencyResult = normalizeListingCurrencyInput(input.currency, {
      defaultIfMissing: true,
      defaultCurrency:
        countryDefaultCurrency(countryResult.data) ?? GUEST_PRICE_CURRENCY,
    });
    if (!currencyResult.success) {
      return currencyResult;
    }
    const petFeeResult = normalizePetFeeWrite(input, {
      defaultIfMissing: true,
    });
    if (!petFeeResult.success) {
      return petFeeResult;
    }
    const timeZoneResult = normalizeTimeZoneWrite(input.timezone, {
      defaultIfMissing: true,
    });
    if (!timeZoneResult.success) {
      return timeZoneResult;
    }

    const locationWKT = `POINT(${input.location.lng} ${input.location.lat})`;
    const supabase = await createClient();

    const commissionResult = await normalizeCommissionWrite(supabase, input);
    if (!commissionResult.success) {
      return commissionResult;
    }

    const insertPayload: Record<string, unknown> = {
      name: input.name.trim(),
      owner_id: input.owner_id,
      description: input.description?.trim() || null,
      address: input.address?.trim() || null,
      city: input.city?.trim() || null,
      province: regionResult.data,
      country: countryResult.data,
      postal_code: postalResult.data,
      currency: currencyResult.data,
      website: websiteResult.data,
      phone: input.phone?.trim() || null,
      commission_type_id: commissionResult.data.commission_type_id,
      commission_value: commissionResult.data.commission_value,
      pet_fee_amount: petFeeResult.data.pet_fee_amount,
      pet_fee_mode: petFeeResult.data.pet_fee_mode,
      timezone: timeZoneResult.data,
      same_day_turnover: input.same_day_turnover !== false,
      plan_code: isOwnerPlanCode(input.plan_code) ? input.plan_code : "starter",
      payment_mode: isParkPaymentMode(input.payment_mode)
        ? input.payment_mode
        : "online",
      location: `SRID=4326;${locationWKT}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let { data: created, error: insertError } = await supabase
      .from("campgrounds")
      .insert(insertPayload)
      .select("id")
      .single();

    // TODO: remove after 20261224050000_campground_timezone.sql is applied.
    // A non-default timezone fails in mapCampgroundWriteError when the column
    // is missing. Default America/Toronto can omit the column until migrate.
    if (
      insertError &&
      isMissingTimezoneColumn(insertError) &&
      timeZoneResult.data === OPERATOR_FALLBACK_TIME_ZONE
    ) {
      const withoutTimeZone = { ...insertPayload };
      delete withoutTimeZone.timezone;
      const retry = await supabase
        .from("campgrounds")
        .insert(withoutTimeZone)
        .select("id")
        .single();
      created = retry.data;
      insertError = retry.error;
    }

    if (insertError) {
      return mapCampgroundWriteError(insertError, {
        petFeeAmount: true,
        commissionValue: true,
      });
    }

    if (!created) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    newCampgroundId = created.id;

    revalidateLocalizedPath(routes.home());
    revalidateLocalizedPath(routes.campgroundDetail(newCampgroundId));
    revalidateLocalizedPath(routes.platformAdmin.root());
    revalidateLocalizedPath(routes.platformAdmin.campgrounds());
    revalidateTag(CAMPGROUND_PROVINCES_CACHE_TAG, "max");
  } catch (err) {
    return handleUnexpectedError(err);
  }

  const locale = await getLocale();
  return redirect({
    href: routes.platformAdmin.campgroundView(newCampgroundId),
    locale,
  });
}

/**
 * Hard-delete a campground (cascades sites / amenity links). Must be inactive
 * first (cheap misclick guard). Storage under `{campgroundId}/` is cleaned
 * best-effort after the response (#57). Bookings → DB_RESOURCE_IN_USE.
 */
export async function deleteCampgroundAction(
  id: string,
): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  if (!isUuid(id)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "id",
    });
  }

  try {
    const supabase = await createClient();

    const existing = await handleDbSingle(
      supabase
        .from("campgrounds")
        .select("id, active")
        .eq("id", id)
        .single(),
    );
    if (!existing.success) return existing;
    if ((existing.data as { active?: boolean }).active) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        reason: "must_deactivate_first",
        field: "active",
      });
    }

    const { data, error } = await supabase
      .from("campgrounds")
      .delete()
      .eq("id", id)
      .eq("active", false)
      .select("id");

    if (error) {
      if (error.code === "23503") {
        return resultError(DbErrorCode.DB_RESOURCE_IN_USE, {
          reason: "resource_in_use",
        });
      }
      return mapPostgrestError(error);
    }

    if (!data || data.length === 0) {
      return resultError(DbErrorCode.DB_NOT_FOUND, {
        reason: "not_deleted",
      });
    }

    const mediaPrefix = campgroundMediaPathPrefix(id);
    after(async () => {
      try {
        await removeParkMediaByPrefix(getSupabaseAdmin(), mediaPrefix);
      } catch (err) {
        console.warn(
          "[park-media] campground delete storage cleanup threw",
          err,
        );
      }
    });

    revalidateLocalizedPath(routes.home());
    revalidateLocalizedPath(routes.campgroundDetail(id));
    revalidateLocalizedPath(routes.platformAdmin.root());
    revalidateLocalizedPath(routes.platformAdmin.campgrounds());
    revalidateTag(CAMPGROUND_PROVINCES_CACHE_TAG, "max");

    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function updateCampgroundAmenitiesAction({
  campgroundId,
  amenityIds,
}: {
  campgroundId: string;
  amenityIds: string[];
}): Promise<ActionResult> {
  const auth = await requireParkOps({ campgroundId });
  if (!auth.success) {
    return auth;
  }

  try {
    const supabase = await createClient();

    // 1. Delete existing links. 0 rows is OK (empty → empty, or first assign).
    //    A hard RLS/error still fails via handleDbNoData.
    const resultDelete = await handleDbNoData(
      supabase
        .from("campground_amenities")
        .delete()
        .eq("campground_id", campgroundId),
    );

    if (!resultDelete.success) {
      return resultDelete;
    }

    // 2. Insert new links with .select() so an RLS-blocked insert cannot
    //    report success after a quiet delete (empty amenity lists are valid).
    if (amenityIds.length > 0) {
      const inserts = amenityIds.map((amenity_id) => ({
        campground_id: campgroundId,
        amenity_id,
      }));

      const resultInsert = await handleDbResponse(
        supabase.from("campground_amenities").insert(inserts).select("amenity_id"),
      );

      if (!resultInsert.success) {
        return resultInsert;
      }

      if (resultInsert.data.length !== amenityIds.length) {
        return resultError(DbErrorCode.DB_PERMISSION_DENIED, {
          reason: "amenity_insert_incomplete",
        });
      }
    }

    revalidateCampgroundPublicAndAdmin(campgroundId);
    revalidateLocalizedPath(
      routes.platformAdmin.campgroundAmenities(campgroundId),
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }

  const locale = await getLocale();
  return redirect({
    href: routes.platformAdmin.campgroundView(campgroundId),
    locale,
  });
}
