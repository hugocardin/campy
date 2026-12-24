import "server-only";

import { parseAgeBandsSnapshot } from "@/lib/age-band-pricing";
import {
  electricityAmpsToRpcArg,
  normalizeElectricityAmps,
} from "@/lib/electricity-amps";
import { listingRegionMatchValues } from "@/lib/listing-regions";
import { createClient } from "@/lib/supabase/server";
import {
  GUEST_ASSISTANT_SEARCH_LIMIT,
  GUEST_ASSISTANT_SITE_LIST_LIMIT,
} from "@/lib/guest-assistant/limits";
import {
  guestAssistantCurrency,
  guestAssistantStayConstraint,
} from "@/lib/guest-assistant/stay-constraints";
import {
  guestAssistantCheckoutHref,
  type GuestAssistantHoldInput,
  type GuestAssistantSearchInput,
  type GuestAssistantSiteStayInput,
} from "@/lib/guest-assistant/tools";
import { routes } from "@/lib/routes";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

type SearchRow = {
  id: string;
  name: string;
  city: string | null;
  province: string | null;
  country: string | null;
  currency?: string | null;
  price_currency?: string | null;
  min_price_per_night?: number | string | null;
  seasonal_rate?: number | string | null;
  season_id?: string | null;
  season_name?: string | null;
  season_start?: string | null;
  season_end?: string | null;
};

type ParkJoin =
  | { active?: boolean | null; currency?: string | null }
  | { active?: boolean | null; currency?: string | null }[]
  | null;

type SiteMembership = {
  id: string;
  name: string;
  stayMode: string;
  maxRigLengthFeet: number | null;
  electricityAmps: number[];
  minStayNights: number;
  maxGuests: number;
  maxPets: number | null;
  siteType: string | null;
  parkActive: boolean;
  currency: string | null;
};

type SeasonalListRow = {
  season_id?: string;
  season_name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  site_id?: string;
  site_name?: string | null;
  stay_mode?: string | null;
  seasonal_rate?: number | string | null;
  available?: boolean | null;
};

function finiteNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parkFromJoin(value: ParkJoin): {
  active: boolean;
  currency: string | null;
} {
  const park = Array.isArray(value) ? value[0] : value;
  return {
    active: park?.active === true,
    currency: guestAssistantCurrency(null, park?.currency ?? null),
  };
}

function stayContext(
  input: GuestAssistantSiteStayInput,
  site: SiteMembership,
  season?: {
    seasonName: string | null;
    seasonStart: string | null;
    seasonEnd: string | null;
  } | null,
) {
  return {
    siteName: site.name,
    checkIn: input.checkIn,
    lastNight: input.lastNight,
    seasonId: input.seasonId,
    seasonName: season?.seasonName ?? null,
    seasonStart: season?.seasonStart ?? null,
    seasonEnd: season?.seasonEnd ?? null,
    currency: site.currency,
  };
}

async function provinceAliases(
  supabase: SessionClient,
  province: string | null,
): Promise<string[] | null> {
  if (!province) return null;
  const raws = await supabase.rpc("list_campground_province_raws");
  const values = Array.isArray(raws.data)
    ? raws.data.map((row) => {
        if (typeof row === "string") return row;
        if (row && typeof row === "object") {
          const first = Object.values(row as Record<string, unknown>)[0];
          return typeof first === "string" ? first : null;
        }
        return null;
      })
    : [];
  const aliases = listingRegionMatchValues(province, values);
  return aliases.length > 0 ? aliases : null;
}

function searchRpcArgs(
  input: GuestAssistantSearchInput,
  aliases: string[] | null,
) {
  return {
    q: input.q,
    province_aliases: aliases,
    require_amps: electricityAmpsToRpcArg(input.amps),
    require_water: input.water,
    require_sewer: input.sewer,
    require_dump_station: false,
    require_driveway_type: null,
    min_rig_length: input.rigLengthFeet,
    stay_kind: null,
    require_site_types: input.siteTypes.length > 0 ? input.siteTypes : null,
    max_price: null,
    require_amenity_codes: null,
    filter_currency: null,
    guest_count: input.party.guests,
    p_adults: input.party.adults,
    p_child_ages: input.party.adults != null ? (input.party.childAges ?? []) : null,
    p_pets: input.party.pets != null && input.party.pets > 0 ? input.party.pets : null,
    sort_key: "name",
    result_limit: GUEST_ASSISTANT_SEARCH_LIMIT,
    filter_country: input.country,
  };
}

export async function executeSearchCampgrounds(
  supabase: SessionClient,
  input: GuestAssistantSearchInput,
) {
  const aliases = await provinceAliases(supabase, input.province);
  const args = searchRpcArgs(input, aliases);
  const rpcName =
    input.stayType === "seasonal"
      ? "search_seasonal_campgrounds"
      : "search_campgrounds";
  const payload =
    input.stayType === "seasonal"
      ? args
      : {
          ...args,
          check_in: input.checkIn,
          check_out: input.checkOut,
        };
  const result = await supabase.rpc(rpcName, payload);
  if (result.error) return { ok: false as const, error: result.error.message };
  const rows = (Array.isArray(result.data) ? result.data : []) as SearchRow[];
  return {
    ok: true as const,
    stayType: input.stayType,
    campgrounds: rows.slice(0, GUEST_ASSISTANT_SEARCH_LIMIT).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      city: row.city,
      province: row.province,
      country: row.country,
      currency: guestAssistantCurrency(row.price_currency, row.currency),
      minPricePerNight: finiteNumber(row.min_price_per_night),
      seasonalRate: finiteNumber(row.seasonal_rate),
      seasonId: row.season_id ? String(row.season_id) : null,
      seasonName: row.season_name ?? null,
      seasonStart: row.season_start ? String(row.season_start).slice(0, 10) : null,
      seasonEnd: row.season_end ? String(row.season_end).slice(0, 10) : null,
      detailHref: routes.campgroundDetail(String(row.id), {
        checkIn: input.checkIn ?? undefined,
        lastNight: input.lastNight ?? undefined,
        guests: input.party.guests ?? undefined,
        adults: input.party.adults ?? undefined,
        childAges: input.party.childAges ?? undefined,
        pets: input.party.pets ?? undefined,
        stayType: input.stayType === "seasonal" ? "seasonal" : undefined,
        seasonId: row.season_id ? String(row.season_id) : undefined,
      }),
    })),
  };
}

async function loadSiteMembership(
  supabase: SessionClient,
  campgroundId: string,
  siteId: string,
) {
  const { data, error } = await supabase
    .from("sites")
    .select(
      "id, name, campground_id, stay_mode, max_rig_length, electricity_amps, min_stay_nights, max_guests, max_pets, site_types!inner (code), campgrounds!inner (active, currency)",
    )
    .eq("id", siteId)
    .eq("campground_id", campgroundId)
    .maybeSingle();
  if (error) return { ok: false as const, error: error.message };
  if (!data) return { ok: false as const, error: "site_not_found" };
  const types = data.site_types as { code?: string } | { code?: string }[] | null;
  const typeCode = Array.isArray(types) ? types[0]?.code : types?.code;
  const park = parkFromJoin(data.campgrounds as ParkJoin);
  const maxPets = data.max_pets == null ? null : Number(data.max_pets);
  return {
    ok: true as const,
    site: {
      id: String(data.id),
      name: String(data.name),
      stayMode: data.stay_mode ? String(data.stay_mode) : "nightly",
      maxRigLengthFeet:
        data.max_rig_length == null ? null : Number(data.max_rig_length),
      electricityAmps: normalizeElectricityAmps(
        Array.isArray(data.electricity_amps) ? data.electricity_amps : [],
      ),
      minStayNights: Number(data.min_stay_nights) || 1,
      maxGuests: Number(data.max_guests) || 0,
      maxPets: maxPets != null && Number.isFinite(maxPets) ? maxPets : null,
      siteType: typeCode ? String(typeCode) : null,
      parkActive: park.active,
      currency: park.currency,
    } satisfies SiteMembership,
  };
}

async function loadStayBands(supabase: SessionClient, campgroundId: string) {
  const snapshot = await supabase.rpc("campground_age_bands_snapshot", {
    p_campground_id: campgroundId,
  });
  if (snapshot.error) {
    return { ok: false as const, error: snapshot.error.message };
  }
  return {
    ok: true as const,
    bands: parseAgeBandsSnapshot(snapshot.data),
  };
}

async function stayConstraintReason(
  supabase: SessionClient,
  input: GuestAssistantSiteStayInput,
  site: SiteMembership,
) {
  const bands = await loadStayBands(supabase, input.campgroundId);
  if (!bands.ok) return bands;

  let petFriendly = true;
  if ((input.party.pets ?? 0) > 0) {
    const friendly = await supabase.rpc("campground_is_pet_friendly", {
      p_campground_id: input.campgroundId,
    });
    if (friendly.error) {
      return { ok: false as const, error: friendly.error.message };
    }
    petFriendly = friendly.data === true;
  }

  return {
    ok: true as const,
    reason: guestAssistantStayConstraint({
      parkActive: site.parkActive,
      stayType: input.stayType,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      minStayNights: site.minStayNights,
      maxGuests: site.maxGuests,
      maxPets: site.maxPets,
      petFriendly,
      party: input.party,
      bands: bands.bands,
    }),
  };
}

async function loadSeasonLabel(
  supabase: SessionClient,
  campgroundId: string,
  seasonId: string | null,
) {
  if (!seasonId) return null;
  const listed = await supabase.rpc("list_guest_campground_seasonal", {
    p_campground_id: campgroundId,
  });
  if (listed.error || !Array.isArray(listed.data)) return null;
  const match = (listed.data as SeasonalListRow[]).find(
    (row) => String(row.season_id) === seasonId,
  );
  if (!match) return null;
  return {
    seasonName: match.season_name ?? null,
    seasonStart: match.start_date ? String(match.start_date).slice(0, 10) : null,
    seasonEnd: match.end_date ? String(match.end_date).slice(0, 10) : null,
  };
}

function unavailableStay(
  input: GuestAssistantSiteStayInput,
  site: SiteMembership | null,
  reason: string,
  season?: {
    seasonName: string | null;
    seasonStart: string | null;
    seasonEnd: string | null;
  } | null,
) {
  return {
    ok: true as const,
    available: false,
    reason,
    stayType: input.stayType,
    site,
    checkoutHref: null,
    ...(site ? stayContext(input, site, season) : {}),
  };
}

export async function executeListCampgroundSites(
  supabase: SessionClient,
  campgroundId: string,
) {
  const park = await supabase
    .from("campgrounds")
    .select("id, active, currency")
    .eq("id", campgroundId)
    .maybeSingle();
  if (park.error) return { ok: false as const, error: park.error.message };
  if (!park.data || park.data.active !== true) {
    return {
      ok: true as const,
      sites: [],
      truncated: false,
      reason: "park_inactive",
      currency: null,
    };
  }

  const { data, error } = await supabase
    .from("sites")
    .select(
      "id, name, stay_mode, max_rig_length, electricity_amps, min_stay_nights, max_guests, max_pets, site_types!inner (code)",
    )
    .eq("campground_id", campgroundId)
    .order("name")
    .limit(GUEST_ASSISTANT_SITE_LIST_LIMIT + 1);
  if (error) return { ok: false as const, error: error.message };
  const rows = data ?? [];
  const truncated = rows.length > GUEST_ASSISTANT_SITE_LIST_LIMIT;
  return {
    ok: true as const,
    truncated,
    currency: guestAssistantCurrency(null, park.data.currency),
    sites: rows.slice(0, GUEST_ASSISTANT_SITE_LIST_LIMIT).map((row) => {
      const types = row.site_types as { code?: string } | { code?: string }[] | null;
      const typeCode = Array.isArray(types) ? types[0]?.code : types?.code;
      const amps = normalizeElectricityAmps(
        Array.isArray(row.electricity_amps) ? row.electricity_amps : [],
      );
      const maxPets = row.max_pets == null ? null : Number(row.max_pets);
      return {
        id: String(row.id),
        name: String(row.name),
        stayMode: row.stay_mode ? String(row.stay_mode) : "nightly",
        siteType: typeCode ? String(typeCode) : null,
        maxRigLengthFeet:
          row.max_rig_length == null ? null : Number(row.max_rig_length),
        electricityAmps: amps,
        electricityLabel:
          amps.length === 0
            ? "none"
            : amps.map((amp) => (amp === 15 ? "15/20 A" : `${amp} A`)).join(" + "),
        minStayNights: Number(row.min_stay_nights) || 1,
        maxGuests: Number(row.max_guests) || 0,
        maxPets: maxPets != null && Number.isFinite(maxPets) ? maxPets : null,
      };
    }),
  };
}

export async function executeListCampgroundSeasons(
  supabase: SessionClient,
  campgroundId: string,
) {
  const listed = await supabase.rpc("list_guest_campground_seasonal", {
    p_campground_id: campgroundId,
  });
  if (listed.error) return { ok: false as const, error: listed.error.message };
  const rows = (Array.isArray(listed.data) ? listed.data : []) as SeasonalListRow[];
  const truncated = rows.length > GUEST_ASSISTANT_SITE_LIST_LIMIT;
  const seasons = new Map<
    string,
    {
      seasonId: string;
      seasonName: string | null;
      seasonStart: string | null;
      seasonEnd: string | null;
      sites: {
        siteId: string;
        siteName: string | null;
        stayMode: string | null;
        seasonalRate: number | null;
        available: boolean;
      }[];
    }
  >();
  for (const row of rows.slice(0, GUEST_ASSISTANT_SITE_LIST_LIMIT)) {
    const seasonId = row.season_id ? String(row.season_id) : "";
    if (!seasonId) continue;
    const current = seasons.get(seasonId) ?? {
      seasonId,
      seasonName: row.season_name ?? null,
      seasonStart: row.start_date ? String(row.start_date).slice(0, 10) : null,
      seasonEnd: row.end_date ? String(row.end_date).slice(0, 10) : null,
      sites: [],
    };
    if (row.site_id) {
      current.sites.push({
        siteId: String(row.site_id),
        siteName: row.site_name ?? null,
        stayMode: row.stay_mode ?? null,
        seasonalRate: finiteNumber(row.seasonal_rate),
        available: row.available === true,
      });
    }
    seasons.set(seasonId, current);
  }
  return {
    ok: true as const,
    truncated,
    seasons: [...seasons.values()],
  };
}

export async function executeCheckAvailability(
  supabase: SessionClient,
  input: GuestAssistantSiteStayInput,
) {
  const membership = await loadSiteMembership(
    supabase,
    input.campgroundId,
    input.siteId,
  );
  if (!membership.ok) return membership;

  const season =
    input.stayType === "seasonal"
      ? await loadSeasonLabel(supabase, input.campgroundId, input.seasonId)
      : null;
  const constraints = await stayConstraintReason(
    supabase,
    input,
    membership.site,
  );
  if (!constraints.ok) return constraints;
  if (constraints.reason) {
    return unavailableStay(input, membership.site, constraints.reason, season);
  }

  if (input.stayType === "seasonal") {
    if (membership.site.stayMode === "nightly") {
      return unavailableStay(input, membership.site, "site_not_seasonal", season);
    }
    const available = await supabase.rpc("seasonal_site_is_available", {
      p_season_id: input.seasonId,
      p_site_id: input.siteId,
    });
    if (available.error) {
      return { ok: false as const, error: available.error.message };
    }
    const isAvailable = available.data === true;
    return {
      ok: true as const,
      available: isAvailable,
      stayType: input.stayType,
      site: membership.site,
      ...stayContext(input, membership.site, season),
      checkoutHref: isAvailable ? guestAssistantCheckoutHref(input) : null,
    };
  }

  if (membership.site.stayMode === "seasonal") {
    return unavailableStay(input, membership.site, "site_seasonal_only");
  }
  const quote = await supabase.rpc("quote_nightly_site", {
    p_site_id: input.siteId,
    p_check_in: input.checkIn,
    p_check_out: input.checkOut,
    p_guests: input.party.guests,
    p_adults: input.party.adults,
    p_child_ages: input.party.childAges,
    p_pets: input.party.pets,
  });
  if (quote.error) return { ok: false as const, error: quote.error.message };
  const total = finiteNumber(quote.data);
  const isAvailable = total != null;
  return {
    ok: true as const,
    available: isAvailable,
    stayType: input.stayType,
    site: membership.site,
    quotedTotal: total,
    ...stayContext(input, membership.site),
    checkoutHref: isAvailable ? guestAssistantCheckoutHref(input) : null,
  };
}

export async function executeQuotePrice(
  supabase: SessionClient,
  input: GuestAssistantSiteStayInput,
) {
  const availability = await executeCheckAvailability(supabase, input);
  if (!availability.ok) return availability;
  if (!availability.available) {
    return {
      ok: true as const,
      available: false,
      reason: "reason" in availability ? availability.reason : null,
      stayType: input.stayType,
      site: "site" in availability ? availability.site : null,
      total: null,
      currency: "currency" in availability ? availability.currency : null,
      checkoutHref: null,
      siteName: "siteName" in availability ? availability.siteName : null,
      checkIn: input.checkIn,
      lastNight: input.lastNight,
      seasonId: input.seasonId,
      seasonName: "seasonName" in availability ? availability.seasonName : null,
      seasonStart: "seasonStart" in availability ? availability.seasonStart : null,
      seasonEnd: "seasonEnd" in availability ? availability.seasonEnd : null,
    };
  }

  if (input.stayType === "seasonal") {
    const listed = await supabase.rpc("list_guest_campground_seasonal", {
      p_campground_id: input.campgroundId,
    });
    if (listed.error) return { ok: false as const, error: listed.error.message };
    const rows = (Array.isArray(listed.data) ? listed.data : []) as SeasonalListRow[];
    const match = rows.find(
      (row) =>
        String(row.season_id) === input.seasonId &&
        String(row.site_id) === input.siteId,
    );
    const total = finiteNumber(match?.seasonal_rate);
    const season = match
      ? {
          seasonName: match.season_name ?? null,
          seasonStart: match.start_date
            ? String(match.start_date).slice(0, 10)
            : null,
          seasonEnd: match.end_date ? String(match.end_date).slice(0, 10) : null,
        }
      : null;
    const site = availability.site ?? null;
    return {
      ok: true as const,
      available: total != null,
      stayType: input.stayType,
      site,
      total,
      currency: availability.currency ?? site?.currency ?? null,
      checkoutHref: total != null ? guestAssistantCheckoutHref(input) : null,
      siteName: availability.siteName ?? site?.name ?? null,
      checkIn: null,
      lastNight: null,
      seasonId: input.seasonId,
      seasonName: season?.seasonName ?? availability.seasonName ?? null,
      seasonStart: season?.seasonStart ?? availability.seasonStart ?? null,
      seasonEnd: season?.seasonEnd ?? availability.seasonEnd ?? null,
    };
  }

  return {
    ok: true as const,
    available: true,
    stayType: input.stayType,
    site: availability.site,
    total:
      "quotedTotal" in availability ? (availability.quotedTotal ?? null) : null,
    currency: availability.currency ?? null,
    checkoutHref: availability.checkoutHref,
    siteName: availability.siteName ?? availability.site?.name ?? null,
    checkIn: input.checkIn,
    lastNight: input.lastNight,
    seasonId: null,
    seasonName: null,
    seasonStart: null,
    seasonEnd: null,
  };
}

export async function executeCreatePendingHold(
  supabase: SessionClient,
  input: GuestAssistantHoldInput,
) {
  const membership = await loadSiteMembership(
    supabase,
    input.campgroundId,
    input.siteId,
  );
  if (!membership.ok) return membership;

  const season =
    input.stayType === "seasonal"
      ? await loadSeasonLabel(supabase, input.campgroundId, input.seasonId)
      : null;
  const constraints = await stayConstraintReason(
    supabase,
    input,
    membership.site,
  );
  if (!constraints.ok) return constraints;
  if (constraints.reason) {
    return {
      ok: false as const,
      error: constraints.reason,
      ...stayContext(input, membership.site, season),
    };
  }

  const rpc =
    input.stayType === "seasonal"
      ? await supabase.rpc("create_seasonal_booking", {
          p_site_id: input.siteId,
          p_season_id: input.seasonId,
          p_guests: input.party.guests,
          p_adults: input.party.adults,
          p_child_ages: input.party.childAges,
          p_pets: input.party.pets,
        })
      : await supabase.rpc("create_booking", {
          p_site_id: input.siteId,
          p_check_in: input.checkIn,
          p_check_out: input.checkOut,
          p_guests: input.party.guests,
          p_adults: input.party.adults,
          p_child_ages: input.party.childAges,
          p_pets: input.party.pets,
        });
  if (rpc.error) return { ok: false as const, error: rpc.error.message };
  const row = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
  if (!row || typeof row !== "object") {
    return { ok: false as const, error: "hold_not_created" };
  }
  const booking = row as {
    id?: string;
    status_name?: string;
    total_price?: number | string;
    hold_expires_at?: string | null;
    check_in?: string;
    check_out?: string;
  };
  return {
    ok: true as const,
    pending: true,
    confirmed: false,
    bookingId: booking.id ? String(booking.id) : null,
    status: booking.status_name ?? "pending",
    total: finiteNumber(booking.total_price),
    holdExpiresAt: booking.hold_expires_at ?? null,
    checkoutHref: guestAssistantCheckoutHref(input),
    site: membership.site,
    ...stayContext(input, membership.site, season),
    note: "Pending hold only. The guest must finish checkout on the booking page. This assistant never confirms a booking or takes payment.",
  };
}
