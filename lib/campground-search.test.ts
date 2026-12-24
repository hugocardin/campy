import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ELECTRICITY_AMP_VALUES } from "./electricity-amps";
import {
  CAMPGROUND_RADIUS_KM_PRESETS,
  CAMPGROUND_SORT_KEYS,
  DEFAULT_CAMPGROUND_RADIUS_KM,
  HOOKUP_AMENITY_CODES,
  SEARCH_CAMPGROUNDS_LIMIT,
  SEARCH_CAMPGROUNDS_RPC_MAX,
  anyHookupFilterActive,
  anySiteFilterActive,
  campgroundRadiusMeters,
  campgroundSortQueryValue,
  formatCampgroundAmpsParam,
  formatDistanceKm,
  parseCampgroundAmps,
  parseCampgroundGeo,
  parseCampgroundHookups,
  parseCampgroundPlaceLabel,
  parseCampgroundRadiusKm,
  appendResolvedHookupSearchParams,
  normalizeHookupFilters,
  parseCampgroundSiteFilters,
  parseCampgroundSort,
  parseHookupFlag,
  parseSearchStayDates,
  searchStayDatesInvalidReason,
  stayDatesHintKey,
  resolveHookupRpcFilters,
  roundCampgroundCoord,
  sanitizeCampgroundSearchTerm,
  validateCampgroundGeo,
} from "./campground-search";

describe("SEARCH_CAMPGROUNDS_LIMIT vs RPC max", () => {
  it("allows LIMIT+1 probe within the SQL clamp", () => {
    assert.ok(
      SEARCH_CAMPGROUNDS_LIMIT + 1 <= SEARCH_CAMPGROUNDS_RPC_MAX,
      `SEARCH_CAMPGROUNDS_LIMIT+1 (${SEARCH_CAMPGROUNDS_LIMIT + 1}) must be ≤ SEARCH_CAMPGROUNDS_RPC_MAX (${SEARCH_CAMPGROUNDS_RPC_MAX})`,
    );
  });
});

describe("parseCampgroundPlaceLabel", () => {
  it("trims, strips controls, and caps length", () => {
    assert.equal(parseCampgroundPlaceLabel("  Québec  "), "Québec");
    assert.equal(parseCampgroundPlaceLabel("a\u0000b"), "ab");
    assert.equal(parseCampgroundPlaceLabel(""), undefined);
    assert.equal(parseCampgroundPlaceLabel(undefined), undefined);
    assert.equal(parseCampgroundPlaceLabel("x".repeat(200))?.length, 120);
  });
});

describe("parseCampgroundSort", () => {
  it("accepts known sorts and defaults otherwise", () => {
    assert.equal(parseCampgroundSort("city"), "city");
    assert.equal(parseCampgroundSort("name-desc"), "name-desc");
    assert.equal(parseCampgroundSort("price"), "price");
    assert.equal(parseCampgroundSort("price-desc"), "price-desc");
    assert.equal(parseCampgroundSort(undefined), "name");
    assert.equal(parseCampgroundSort("nope"), "name");
  });

  it("defaults to distance when geo is active", () => {
    assert.equal(parseCampgroundSort(undefined, { geoActive: true }), "distance");
    assert.equal(parseCampgroundSort("distance", { geoActive: true }), "distance");
    assert.equal(parseCampgroundSort("distance", { geoActive: false }), "name");
    assert.equal(parseCampgroundSort("name", { geoActive: true }), "name");
  });

  it("keeps price sorts with or without geo (near RPC sort_key)", () => {
    assert.equal(parseCampgroundSort("price", { geoActive: true }), "price");
    assert.equal(
      parseCampgroundSort("price-desc", { geoActive: true }),
      "price-desc",
    );
    assert.equal(parseCampgroundSort("price", { geoActive: false }), "price");
  });

  it("accepts rating sort with or without geo", () => {
    assert.equal(parseCampgroundSort("rating"), "rating");
    assert.equal(parseCampgroundSort("rating", { geoActive: true }), "rating");
    assert.equal(parseCampgroundSort("rating", { geoActive: false }), "rating");
  });
});

describe("campgroundSortQueryValue", () => {
  it("omits only the mode default so geo+name round-trips", () => {
    assert.equal(campgroundSortQueryValue("distance", true), undefined);
    assert.equal(campgroundSortQueryValue("name", true), "name");
    assert.equal(campgroundSortQueryValue("name", false), undefined);
    assert.equal(campgroundSortQueryValue("distance", false), "distance");
    assert.equal(campgroundSortQueryValue("city", true), "city");
    assert.equal(campgroundSortQueryValue("price", true), "price");
    assert.equal(campgroundSortQueryValue("price-desc", false), "price-desc");
    assert.equal(campgroundSortQueryValue("rating", true), "rating");
    assert.equal(campgroundSortQueryValue("rating", false), "rating");

    assert.equal(
      parseCampgroundSort(campgroundSortQueryValue("name", true), {
        geoActive: true,
      }),
      "name",
    );
    assert.equal(
      parseCampgroundSort(campgroundSortQueryValue("distance", true), {
        geoActive: true,
      }),
      "distance",
    );
  });
});

describe("CAMPGROUND_SORT_KEYS", () => {
  it("lists every CampgroundSort the near SQL whitelist accepts", () => {
    // Keep in sync with search_campgrounds_near v_sort IN (...).
    assert.deepEqual([...CAMPGROUND_SORT_KEYS].sort(), [
      "city",
      "distance",
      "name",
      "name-desc",
      "price",
      "price-desc",
      "province",
      "rating",
    ]);
    for (const key of CAMPGROUND_SORT_KEYS) {
      assert.equal(parseCampgroundSort(key, { geoActive: true }), key);
      assert.equal(
        parseCampgroundSort(key, { geoActive: false }),
        key === "distance" ? "name" : key,
      );
    }
  });
});

describe("sanitizeCampgroundSearchTerm", () => {
  it("strips PostgREST / ilike breakers and wildcards", () => {
    assert.equal(sanitizeCampgroundSearchTerm("  St. John's  "), "St. John's");
    assert.equal(sanitizeCampgroundSearchTerm("a%b_c*d"), "a b c d");
    assert.equal(sanitizeCampgroundSearchTerm('x(y),z\\"'), "x y z");
  });
});

describe("parseCampgroundRadiusKm", () => {
  it("only accepts presets", () => {
    for (const km of CAMPGROUND_RADIUS_KM_PRESETS) {
      assert.equal(parseCampgroundRadiusKm(String(km)), km);
    }
    assert.equal(parseCampgroundRadiusKm("30"), undefined);
    assert.equal(parseCampgroundRadiusKm(undefined), undefined);
    assert.equal(DEFAULT_CAMPGROUND_RADIUS_KM, 50);
  });
});

describe("roundCampgroundCoord", () => {
  it("rounds to ~1 km privacy decimals", () => {
    assert.equal(roundCampgroundCoord(49.282711), 49.28);
    assert.equal(roundCampgroundCoord(-123.120735), -123.12);
  });
});

describe("validateCampgroundGeo / parseCampgroundGeo", () => {
  it("requires valid lat, lng, and radiusKm together and rounds", () => {
    assert.deepEqual(
      validateCampgroundGeo(49.2827, -123.1207, 50),
      { lat: 49.28, lng: -123.12, radiusKm: 50 },
    );
    assert.deepEqual(
      parseCampgroundGeo({ lat: "49.2827", lng: "-123.1207", radiusKm: "50" }),
      { lat: 49.28, lng: -123.12, radiusKm: 50 },
    );
    assert.equal(
      parseCampgroundGeo({ lat: "49.28", lng: "-123.12" }),
      undefined,
    );
    assert.equal(
      parseCampgroundGeo({ lat: "0", lng: "0", radiusKm: "25" }),
      undefined,
    );
    assert.equal(
      parseCampgroundGeo({ lat: "91", lng: "0", radiusKm: "25" }),
      undefined,
    );
    assert.equal(
      parseCampgroundGeo({ lat: "abc", lng: "-123", radiusKm: "50" }),
      undefined,
    );
    assert.equal(validateCampgroundGeo(49.28, -123.12, 30), undefined);
  });
});

describe("campgroundRadiusMeters", () => {
  it("converts km to meters", () => {
    assert.equal(campgroundRadiusMeters(25), 25000);
    assert.equal(campgroundRadiusMeters(100), 100000);
    assert.equal(campgroundRadiusMeters(200), 200000);
    assert.equal(campgroundRadiusMeters(500), 500000);
    assert.equal(campgroundRadiusMeters(1000), 1000000);
  });
});

describe("formatDistanceKm", () => {
  it("formats metres as whole km labels", () => {
    assert.equal(formatDistanceKm(500), "<1");
    assert.equal(formatDistanceKm(1200), "1");
    assert.equal(formatDistanceKm(12500), "13");
    assert.equal(formatDistanceKm(null), null);
  });
});

describe("hookup URL filters", () => {
  it("maps stable water/sewer amenity codes", () => {
    assert.equal(HOOKUP_AMENITY_CODES.water, "WATER");
    assert.equal(HOOKUP_AMENITY_CODES.sewer, "SEWER");
  });

  it("only treats 1 as true", () => {
    assert.equal(parseHookupFlag("1"), true);
    assert.equal(parseHookupFlag("true"), false);
    assert.equal(parseHookupFlag("yes"), false);
    assert.equal(parseHookupFlag("0"), false);
    assert.equal(parseHookupFlag(undefined), false);
  });

  it("parses amps + water/sewer URL params", () => {
    assert.deepEqual(
      parseCampgroundHookups({
        amps: "none,30",
        water: "true",
        sewer: "1",
      }),
      { amps: ["none", 30], water: false, sewer: true, fullHookup: false },
    );
    assert.equal(
      anyHookupFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
      }),
      false,
    );
    assert.equal(
      anyHookupFilterActive({
        amps: [30],
        water: false,
        sewer: false,
        fullHookup: false,
      }),
      true,
    );
  });

  it("parses fullHookup without forcing water/sewer into state", () => {
    assert.deepEqual(
      parseCampgroundHookups({ fullHookup: "1" }),
      {
        amps: [],
        water: false,
        sewer: false,
        fullHookup: true,
      },
    );
    assert.equal(
      anyHookupFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: true,
      }),
      true,
    );
  });

  it("strips amp none when fullHookup is on (URL normalize)", () => {
    assert.deepEqual(
      normalizeHookupFilters({
        amps: ["none", 50],
        water: false,
        sewer: false,
        fullHookup: true,
      }),
      { amps: [50], water: false, sewer: false, fullHookup: true },
    );
    assert.deepEqual(
      parseCampgroundHookups({ fullHookup: "1", amps: "none" }),
      { amps: [], water: false, sewer: false, fullHookup: true },
    );
  });

  it("expands fullHookup to any non-zero amps for the RPC", () => {
    assert.deepEqual(
      resolveHookupRpcFilters({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: true,
      }),
      {
        amps: [...ELECTRICITY_AMP_VALUES],
        water: true,
        sewer: true,
      },
    );
    assert.deepEqual(
      resolveHookupRpcFilters({
        amps: ["none", 50],
        water: true,
        sewer: true,
        fullHookup: true,
      }),
      {
        amps: [50],
        water: true,
        sewer: true,
      },
    );
    assert.deepEqual(
      resolveHookupRpcFilters({
        amps: [30],
        water: true,
        sewer: false,
        fullHookup: false,
      }),
      { amps: [30], water: true, sewer: false },
    );
  });

  it("resolved hookup params collide fullHookup with water+sewer+all amps", () => {
    const fromFlag = new URLSearchParams();
    appendResolvedHookupSearchParams(fromFlag, {
      amps: [],
      water: false,
      sewer: false,
      fullHookup: true,
    });
    const fromExpanded = new URLSearchParams();
    appendResolvedHookupSearchParams(fromExpanded, {
      amps: [...ELECTRICITY_AMP_VALUES],
      water: true,
      sewer: true,
      fullHookup: false,
    });
    assert.equal(fromFlag.toString(), fromExpanded.toString());
    assert.equal(fromFlag.get("amps"), "15,30,50");
    assert.equal(fromFlag.get("water"), "1");
    assert.equal(fromFlag.get("sewer"), "1");
    assert.equal(fromFlag.get("fullHookup"), null);
  });

  it("maps legacy electricity=1 to any amp when amps absent", () => {
    assert.deepEqual(parseCampgroundAmps({ electricity: "1" }), [
      ...ELECTRICITY_AMP_VALUES,
    ]);
    assert.deepEqual(
      parseCampgroundAmps({ amps: "30", electricity: "1" }),
      [30],
    );
  });

  it("drops invalid amps URL tokens including raw 20", () => {
    assert.deepEqual(parseCampgroundAmps({ amps: "20,30" }), [30]);
    // Whole filter disappears when amps is present but every token is junk.
    assert.deepEqual(parseCampgroundAmps({ amps: "20" }), []);
    // electricity=1 fallback does not run when amps is present.
    assert.deepEqual(parseCampgroundAmps({ amps: "20", electricity: "1" }), []);
  });

  it("serializes amps for the URL", () => {
    assert.equal(formatCampgroundAmpsParam([]), undefined);
    assert.equal(formatCampgroundAmpsParam(["none", 50, 15]), "none,15,50");
  });
});

describe("site filters (dump / driveway / rig / stay / types / price)", () => {
  it("parses the seasonal stay filter from stayType", () => {
    assert.equal(
      parseCampgroundSiteFilters({ stayType: "seasonal" }).stayType,
      "seasonal",
    );
    assert.equal(
      parseCampgroundSiteFilters({ stayType: "nightly" }).stayType,
      "nightly",
    );
  });

  it("parses dump driveway rig stay URL params", () => {
    assert.deepEqual(
      parseCampgroundSiteFilters({
        dump: "1",
        driveway: "pull_through",
        rigLength: "35",
        stay: "camping",
        water: "1",
      }),
      {
        amps: [],
        water: true,
        sewer: false,
        fullHookup: false,
        dumpStation: true,
        drivewayType: "PULL_THROUGH",
        rigLength: 35,
        stayKind: "camping",
        stayType: undefined,
        siteTypes: [],
        maxPrice: undefined,
        priceCurrency: undefined,
        amenityCodes: [],
        checkIn: undefined,
        lastNight: undefined,
        guests: undefined,
      },
    );
  });

  it("parses amenities URL param (AND park amenities)", () => {
    assert.deepEqual(
      parseCampgroundSiteFilters({
        amenities: "wifi,pet_friendly,water",
      }).amenityCodes,
      ["PET_FRIENDLY", "WIFI"],
    );
  });

  it("ignores rig length and driveway when stay is lodging", () => {
    const filters = parseCampgroundSiteFilters({
      rigLength: "40",
      driveway: "pull_through",
      stay: "lodging",
    });
    assert.equal(filters.stayKind, "lodging");
    assert.equal(filters.rigLength, undefined);
    assert.equal(filters.drivewayType, undefined);
  });

  it("ignores rig length and driveway when fine types are lodging-only", () => {
    const lodgingCodes = new Set(["LODGING"]);
    const filters = parseCampgroundSiteFilters(
      {
        types: "lodging",
        rigLength: "40",
        driveway: "pull_through",
      },
      lodgingCodes,
    );
    assert.deepEqual(filters.siteTypes, ["LODGING"]);
    assert.equal(filters.rigLength, undefined);
    assert.equal(filters.drivewayType, undefined);
  });

  it("parses fine site types and maxPrice; drops types incompatible with stay", () => {
    const lodgingCodes = new Set(["LODGING"]);
    assert.deepEqual(
      parseCampgroundSiteFilters(
        {
          types: "tent,rv,lodging",
          maxPrice: "75",
          stay: "camping",
        },
        lodgingCodes,
      ).siteTypes,
      ["RV", "TENT"],
    );
    assert.equal(
      parseCampgroundSiteFilters({ maxPrice: "75" }).maxPrice,
      75,
    );
    assert.equal(
      parseCampgroundSiteFilters({
        maxPrice: "75",
        currency: "usd",
      }).priceCurrency,
      "USD",
    );
  });

  it("parses optional stay dates (D8) without applying incomplete pairs", () => {
    const both = parseCampgroundSiteFilters({
      checkIn: "2099-07-01",
      lastNight: "2099-07-03",
    });
    assert.equal(both.checkIn, "2099-07-01");
    assert.equal(both.lastNight, "2099-07-03");
    assert.equal(
      anySiteFilterActive(both),
      true,
    );
    const partial = parseCampgroundSiteFilters({
      checkIn: "2099-07-01",
    });
    assert.equal(partial.checkIn, "2099-07-01");
    assert.equal(partial.lastNight, undefined);
    assert.equal(anySiteFilterActive(partial), false);

    const guestsOnly = parseCampgroundSiteFilters({ guests: "4" });
    assert.equal(guestsOnly.guests, 4);
    // A25: guests is a capacity matching filter (and per-person pricing).
    assert.equal(anySiteFilterActive(guestsOnly), true);
    assert.equal(parseCampgroundSiteFilters({ guests: "0" }).guests, undefined);
    assert.equal(parseCampgroundSiteFilters({ guests: "99" }).guests, undefined);
    assert.deepEqual(parseCampgroundSiteFilters({ types: "" }).siteTypes, []);
    assert.deepEqual(
      parseCampgroundSiteFilters({ types: "bad code,1BAD" }).siteTypes,
      [],
    );
    assert.equal(
      parseCampgroundSiteFilters({ maxPrice: "0" }).maxPrice,
      undefined,
    );
  });

  it("detects any site filter active", () => {
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: false,
        siteTypes: [],
        amenityCodes: [],
      }),
      false,
    );
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: true,
        siteTypes: [],
        amenityCodes: [],
      }),
      true,
    );
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: false,
        siteTypes: ["TENT"],
        amenityCodes: [],
      }),
      true,
    );
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: false,
        siteTypes: [],
        maxPrice: 40,
        amenityCodes: [],
      }),
      true,
    );
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: false,
        siteTypes: [],
        amenityCodes: ["WIFI"],
      }),
      true,
    );
    assert.equal(
      anySiteFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: true,
        dumpStation: false,
        siteTypes: [],
        amenityCodes: [],
      }),
      true,
    );
    assert.equal(
      anyHookupFilterActive({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
      }),
      false,
    );
  });
});

describe("parseSearchStayDates", () => {
  it("converts inclusive last night to exclusive check_out", () => {
    const stay = parseSearchStayDates({
      checkIn: "2099-07-01",
      lastNight: "2099-07-03",
    });
    assert.deepEqual(stay, {
      checkIn: "2099-07-01",
      lastNight: "2099-07-03",
      checkOut: "2099-07-04",
      nights: 3,
    });
  });

  it("rejects incomplete, inverted, too-long, or past stays", () => {
    assert.equal(
      parseSearchStayDates({ checkIn: "2099-07-01" }),
      undefined,
    );
    assert.equal(
      parseSearchStayDates({
        checkIn: "2099-07-05",
        lastNight: "2099-07-01",
      }),
      undefined,
    );
    assert.equal(
      parseSearchStayDates({
        checkIn: "2099-01-01",
        lastNight: "2099-05-01",
      }),
      undefined,
    );
    assert.equal(
      parseSearchStayDates({
        checkIn: "2020-01-01",
        lastNight: "2020-01-02",
      }),
      undefined,
    );
  });

  it("accepts same-day and exactly BOOKING_MAX_NIGHTS; rejects 91", () => {
    const one = parseSearchStayDates({
      checkIn: "2099-07-01",
      lastNight: "2099-07-01",
    });
    assert.equal(one?.nights, 1);
    assert.equal(one?.checkOut, "2099-07-02");

    // 90 nights: checkIn 2099-01-01 → lastNight 2099-03-31
    const maxOk = parseSearchStayDates({
      checkIn: "2099-01-01",
      lastNight: "2099-03-31",
    });
    assert.equal(maxOk?.nights, 90);

    // 91 nights: lastNight 2099-04-01
    assert.equal(
      parseSearchStayDates({
        checkIn: "2099-01-01",
        lastNight: "2099-04-01",
      }),
      undefined,
    );
  });

  it("pins earliest check-in boundary via injected earliestCheckInUtc", () => {
    const earliest = "2099-06-15";
    assert.deepEqual(
      parseSearchStayDates({
        checkIn: earliest,
        lastNight: earliest,
        earliestCheckInUtc: earliest,
      })?.checkIn,
      earliest,
    );
    assert.equal(
      parseSearchStayDates({
        checkIn: "2099-06-14",
        lastNight: "2099-06-14",
        earliestCheckInUtc: earliest,
      }),
      undefined,
    );
  });
});

describe("searchStayDatesInvalidReason", () => {
  const earliest = "2099-06-15";

  it("returns undefined for empty drafts", () => {
    assert.equal(searchStayDatesInvalidReason({}), undefined);
  });

  it("reports incomplete when only one side is set", () => {
    assert.equal(
      searchStayDatesInvalidReason({ checkIn: "2099-07-01" }),
      "incomplete",
    );
    assert.equal(
      searchStayDatesInvalidReason({ lastNight: "2099-07-01" }),
      "incomplete",
    );
  });

  it("prefers in_past over range when both apply", () => {
    assert.equal(
      searchStayDatesInvalidReason({
        checkIn: "2099-06-01",
        lastNight: "2099-05-01",
        earliestCheckInUtc: earliest,
      }),
      "in_past",
    );
  });

  it("reports range, too_long, and in_past", () => {
    assert.equal(
      searchStayDatesInvalidReason({
        checkIn: "2099-07-05",
        lastNight: "2099-07-01",
        earliestCheckInUtc: earliest,
      }),
      "range",
    );
    assert.equal(
      searchStayDatesInvalidReason({
        checkIn: "2099-01-01",
        lastNight: "2099-04-01",
        earliestCheckInUtc: "2099-01-01",
      }),
      "too_long",
    );
    assert.equal(
      searchStayDatesInvalidReason({
        checkIn: "2099-06-14",
        lastNight: "2099-06-16",
        earliestCheckInUtc: earliest,
      }),
      "in_past",
    );
  });
});

describe("stayDatesHintKey", () => {
  const earliest = "2099-06-15";

  it("maps reasons and valid pairs to message keys", () => {
    assert.equal(stayDatesHintKey({}), "stayDatesHint");
    assert.equal(
      stayDatesHintKey({ checkIn: "2099-07-01" }),
      "stayDatesHint",
    );
    assert.equal(
      stayDatesHintKey({
        checkIn: "2099-07-05",
        lastNight: "2099-07-01",
        earliestCheckInUtc: earliest,
      }),
      "stayDatesErrorRange",
    );
    assert.equal(
      stayDatesHintKey({
        checkIn: "2099-01-01",
        lastNight: "2099-04-01",
        earliestCheckInUtc: "2099-01-01",
      }),
      "stayDatesErrorTooLong",
    );
    assert.equal(
      stayDatesHintKey({
        checkIn: "2099-06-14",
        lastNight: "2099-06-16",
        earliestCheckInUtc: earliest,
      }),
      "stayDatesErrorInPast",
    );
    assert.equal(
      stayDatesHintKey({
        checkIn: "2099-07-01",
        lastNight: "2099-07-03",
        earliestCheckInUtc: earliest,
      }),
      "stayDatesActiveHint",
    );
  });
});
