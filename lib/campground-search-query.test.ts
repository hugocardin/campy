import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCampgroundSearchParams,
  campgroundSearchKey,
  campgroundSearchParamsEqual,
  clearedCampgroundQueryState,
  hookupsKey,
  siteFiltersKey,
  withLatestCampgroundFilters,
} from "./campground-search-query";

const base = {
  q: "lake",
  sort: "name" as const,
  province: "BC",
  country: "",
  lat: 49.28,
  lng: -123.12,
  radiusKm: 50 as const,
  amps: [30 as const, "none" as const],
  water: false,
  sewer: true,
  fullHookup: false,
  dumpStation: true,
  drivewayType: "PULL_THROUGH" as const,
  rigLength: 35,
  stayKind: "camping" as const,
  siteTypes: ["TENT" as const, "RV" as const],
  maxPrice: 80,
  amenityCodes: ["WIFI", "PET_FRIENDLY"],
};

/** Seeded lodging codes from `site_types.is_lodging` (#67). */
const SEED_LODGING_CODES = new Set(["LODGING"]);

describe("withLatestCampgroundFilters", () => {
  it("preserves site filters when only sort changes", () => {
    const next = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "city",
    });
    assert.equal(next.sort, "city");
    // normalizeHookupFilters / normalizeElectricityAmpFilters order none first.
    assert.deepEqual(next.amps, ["none", 30]);
    assert.equal(next.water, false);
    assert.equal(next.sewer, true);
    assert.equal(next.dumpStation, true);
    assert.equal(next.drivewayType, "PULL_THROUGH");
    assert.equal(next.rigLength, 35);
    assert.equal(next.stayKind, "camping");
    assert.equal(next.province, "BC");
  });

  it("clears driveway when switching to lodging but keeps rigLength URL state", () => {
    const next = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      stayKind: "lodging",
    });
    assert.equal(next.stayKind, "lodging");
    // Length URL state survives lodging (like unit); RPC ignores it.
    assert.equal(next.rigLength, 35);
    assert.equal(next.drivewayType, undefined);
  });

  it("allows toggling dump station", () => {
    const next = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      dumpStation: false,
    });
    assert.equal(next.dumpStation, false);
  });
});

describe("buildCampgroundSearchParams / clear", () => {
  it("emits dump, driveway, rigLength, stay, types, maxPrice, amenities", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("q"), "lake");
    assert.equal(params.get("province"), "BC");
    assert.equal(params.get("amps"), "none,30");
    assert.equal(params.get("sewer"), "1");
    assert.equal(params.get("dump"), "1");
    assert.equal(params.get("driveway"), "pull_through");
    assert.equal(params.get("rigLength"), "35");
    // base fixture has no rigUnit → omitted until the guest sets a unit.
    assert.equal(params.get("rigUnit"), null);
    assert.equal(params.get("stay"), "camping");
    assert.equal(params.get("types"), "rv,tent");
    assert.equal(params.get("maxPrice"), "80");
    // maxPrice implies currency scope (default CAD).
    assert.equal(params.get("currency"), "CAD");
    assert.equal(params.get("amenities"), "pet_friendly,wifi");
    assert.equal(params.get("checkIn"), null);
    assert.equal(params.get("lastNight"), null);
  });

  it("emits checkIn/lastNight only for a valid stay pair (D8)", () => {
    const params = buildCampgroundSearchParams({
      ...clearedCampgroundQueryState(),
      checkIn: "2099-07-01",
      lastNight: "2099-07-03",
    });
    assert.equal(params.get("checkIn"), "2099-07-01");
    assert.equal(params.get("lastNight"), "2099-07-03");

    const incomplete = buildCampgroundSearchParams({
      ...clearedCampgroundQueryState(),
      checkIn: "2099-07-01",
    });
    assert.equal(incomplete.get("checkIn"), null);
    assert.equal(incomplete.get("lastNight"), null);
  });

  it("emits guests when in range (A23)", () => {
    const params = buildCampgroundSearchParams({
      ...clearedCampgroundQueryState(),
      guests: 4,
    });
    assert.equal(params.get("guests"), "4");

    const omitted = buildCampgroundSearchParams(clearedCampgroundQueryState());
    assert.equal(omitted.get("guests"), null);
    assert.equal(omitted.get("view"), null);
  });

  it("preserves list and map view modes and omits default split", () => {
    const list = buildCampgroundSearchParams({
      ...clearedCampgroundQueryState(),
      viewMode: "list",
    });
    assert.equal(list.get("view"), "list");

    const next = withLatestCampgroundFilters(
      { ...clearedCampgroundQueryState(), viewMode: "map", q: "lake", sort: "name" },
      { q: "lake", sort: "price" },
    );
    assert.equal(next.viewMode, "map");
    assert.equal(buildCampgroundSearchParams(next).get("view"), "map");

    const keyWith = siteFiltersKey({
      amps: [],
      water: false,
      sewer: false,
      fullHookup: false,
      dumpStation: false,
      siteTypes: [],
      amenityCodes: [],
      guests: 4,
    });
    const keyWithout = siteFiltersKey({
      amps: [],
      water: false,
      sewer: false,
      fullHookup: false,
      dumpStation: false,
      siteTypes: [],
      amenityCodes: [],
    });
    assert.notEqual(keyWith, keyWithout);
  });

  it("emits currency with maxPrice or price-sort preference (sort does not scope)", () => {
    const usd = buildCampgroundSearchParams({
      ...base,
      maxPrice: 60,
      priceCurrency: "USD",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(usd.get("currency"), "USD");
    assert.equal(usd.get("maxPrice"), "60");

    const priceSort = buildCampgroundSearchParams({
      q: "",
      sort: "price",
      province: "",
      country: "",
      amps: [],
      water: false,
      sewer: false,
      fullHookup: false,
      dumpStation: false,
      siteTypes: [],
      amenityCodes: [],
    });
    // Preference for grouping (CAD default) — RPC still lists other currencies.
    assert.equal(priceSort.get("currency"), "CAD");
    assert.equal(priceSort.get("sort"), "price");
  });

  it("allows toggling amenity codes", () => {
    const next = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      amenityCodes: ["POOL"],
    });
    assert.deepEqual(next.amenityCodes, ["POOL"]);
  });

  it("emits rigUnit=m when metres selected (rigLength stays feet)", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      rigUnit: "m",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("rigLength"), "35");
    assert.equal(params.get("rigUnit"), "m");
  });

  it("emits rigUnit=ft when feet selected (explicit, not omit)", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      rigUnit: "ft",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("rigUnit"), "ft");
  });

  it("keeps rigLength and rigUnit through lodging in the URL", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      stayKind: "lodging",
      rigUnit: "m",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("stay"), "lodging");
    assert.equal(params.get("rigLength"), "35");
    assert.equal(params.get("rigUnit"), "m");
  });

  it("restores rigUnit and rigLength after camping → lodging → camping", () => {
    const lodging = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      stayKind: "lodging",
      rigUnit: "m",
    });
    assert.equal(lodging.rigLength, 35);
    assert.equal(lodging.rigUnit, "m");
    const back = withLatestCampgroundFilters(lodging, {
      q: "lake",
      sort: "name",
      stayKind: "camping",
    });
    assert.equal(back.rigUnit, "m");
    assert.equal(back.rigLength, 35);
    assert.equal(buildCampgroundSearchParams(back).get("rigUnit"), "m");
  });

  it("Clear removes filters and geo", () => {
    const params = buildCampgroundSearchParams(clearedCampgroundQueryState());
    assert.equal(params.toString(), "");
  });

  it("emits empty rigLength when explicitly cleared (suppress profile default)", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      rigLength: null,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("rigLength"), "");
    assert.equal(params.has("rigLength"), true);
  });

  it("keeps omit when length equals profile default (no materialize)", () => {
    const withDefaultOmit = withLatestCampgroundFilters(
      { ...base, rigLength: undefined, water: false },
      { q: "lake", sort: "name", water: true, rigLength: undefined },
    );
    assert.equal(withDefaultOmit.rigLength, undefined);
    assert.equal(withDefaultOmit.water, true);
    const params = buildCampgroundSearchParams({
      ...withDefaultOmit,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("rigLength"), null);
    assert.equal(params.get("water"), "1");
  });

  it("keeps explicit clear through lodging round trip", () => {
    const lodging = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      stayKind: "lodging",
      rigLength: null,
      rigUnit: "m",
    });
    assert.equal(lodging.rigLength, null);
    assert.equal(lodging.rigUnit, "m");
    const params = buildCampgroundSearchParams({
      ...lodging,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("rigLength"), "");
    assert.equal(params.get("rigUnit"), "m");
    const back = withLatestCampgroundFilters(lodging, {
      q: "lake",
      sort: "name",
      stayKind: "camping",
    });
    assert.equal(back.rigLength, null);
  });

  it("emits place only with active geo", () => {
    const withGeo = buildCampgroundSearchParams({
      ...base,
      q: "",
      place: "Québec, Canada",
    });
    assert.equal(withGeo.get("place"), "Québec, Canada");
    assert.equal(withGeo.get("lat"), "49.28");
    const withoutGeo = buildCampgroundSearchParams({
      ...base,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
      place: "Québec, Canada",
    });
    assert.equal(withoutGeo.get("place"), null);
  });

  it("emits a country filter and omits an unknown country", () => {
    const us = buildCampgroundSearchParams({
      ...base,
      country: "us",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(us.get("country"), "US");
    const unknown = buildCampgroundSearchParams({
      ...base,
      country: "ZZ",
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(unknown.get("country"), null);
  });

  it("campgroundSearchParamsEqual ignores key order", () => {
    const a = new URLSearchParams("b=2&a=1");
    const b = new URLSearchParams("a=1&b=2");
    assert.equal(campgroundSearchParamsEqual(a, b), true);
    assert.equal(
      campgroundSearchParamsEqual(a, new URLSearchParams("a=1&b=3")),
      false,
    );
  });

  it("campgroundSearchKey ignores sort and place label", () => {
    assert.equal(
      campgroundSearchKey({
        q: "lake",
        province: "BC",
        lat: 49.28,
        lng: -123.12,
        radiusKm: 50,
        siteFiltersKey: "water=1",
      }),
      "lake|BC||49.28,-123.12,50|water=1",
    );
  });

  it("siteFiltersKey is stable for comparisons", () => {
    assert.equal(
      siteFiltersKey({
        amps: ["none", 30],
        water: false,
        sewer: true,
        fullHookup: false,
        dumpStation: true,
        drivewayType: "BACK_IN",
        rigLength: 28,
        stayKind: "camping",
        siteTypes: ["TENT"],
        maxPrice: 60,
        amenityCodes: ["WIFI", "POOL"],
      }),
      "none,30|0|1|0|1|BACK_IN|28|camping||tent|60||pool,wifi||||||",
    );
    assert.equal(
      siteFiltersKey({
        amps: [],
        water: false,
        sewer: false,
        fullHookup: false,
        dumpStation: false,
        siteTypes: [],
        amenityCodes: [],
        checkIn: "2099-07-01",
        lastNight: "2099-07-03",
      }),
      "|0|0|0|0|||||||||2099-07-01|2099-07-03||||",
    );
    assert.equal(
      hookupsKey({ amps: [], water: false, sewer: false, fullHookup: false }),
      "|0|0|0",
    );
  });

  it("emits fullHookup without forcing water/sewer into the URL", () => {
    const params = buildCampgroundSearchParams({
      ...base,
      fullHookup: true,
      water: false,
      sewer: false,
      amps: ["none", 30],
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
    });
    assert.equal(params.get("fullHookup"), "1");
    // Stored water/sewer stay off; RPC ORs them. Amp none stripped by normalize.
    assert.equal(params.get("water"), null);
    assert.equal(params.get("sewer"), null);
    assert.equal(params.get("amps"), "30");
  });

  it("normalizes fullHookup + none when patching query state", () => {
    const next = withLatestCampgroundFilters(base, {
      q: "lake",
      sort: "name",
      fullHookup: true,
      amps: ["none"],
    });
    assert.equal(next.fullHookup, true);
    assert.deepEqual(next.amps, []);
    assert.equal(next.water, false);
    assert.equal(next.sewer, true);
  });

  it("drops cabin buckets when stay switches to camping", () => {
    const next = withLatestCampgroundFilters(
      {
        ...base,
        stayKind: undefined,
        siteTypes: ["LODGING"],
        siteBuckets: ["cabin"],
        siteBucketsActive: true,
      },
      {
        q: "lake",
        sort: "name",
        stayKind: "camping",
      },
      SEED_LODGING_CODES,
    );
    assert.deepEqual(next.siteBuckets, []);
    assert.equal(
      buildCampgroundSearchParams(next, SEED_LODGING_CODES).get("siteTypes"),
      null,
    );
  });

  it("clears camping site types when switching to lodging", () => {
    const next = withLatestCampgroundFilters(
      base,
      {
        q: "lake",
        sort: "name",
        stayKind: "lodging",
      },
      SEED_LODGING_CODES,
    );
    assert.deepEqual(next.siteTypes, []);
  });

  it("clears driveway when fine types become lodging-only; keeps rigLength", () => {
    const next = withLatestCampgroundFilters(
      base,
      {
        q: "lake",
        sort: "name",
        siteTypes: ["LODGING"],
        stayKind: undefined,
      },
      SEED_LODGING_CODES,
    );
    assert.deepEqual(next.siteTypes, ["LODGING"]);
    assert.equal(next.rigLength, 35);
    assert.equal(next.drivewayType, undefined);
  });
});
