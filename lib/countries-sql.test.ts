import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  COUNTRIES,
  COUNTRY_CODES,
  foldCountryKey,
  parseCountryCode,
  resolveRegionCode,
} from "./countries";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = join(
  root,
  "supabase/migrations/20261223220000_country_config_slice1.sql",
);
const smokePath = join(root, "supabase/tests/country_config_smoke.sql");

describe("country config SQL (issue 194 slice 1)", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("backfills Canadian campgrounds and constrains country to CA/US/MX", () => {
    assert.match(sql, /normalize_listing_country/);
    assert.match(sql, /ALTER COLUMN country SET DEFAULT 'CA'/);
    assert.match(sql, /ALTER COLUMN country SET NOT NULL/);
    assert.match(sql, /campgrounds_country_check/);
    assert.match(sql, /Existing Canadian rows backfilled to CA/);
  });

  it("pins SQL country aliases to parseCountryCode", () => {
    for (const code of COUNTRY_CODES) {
      const cfg = COUNTRIES[code];
      for (const alias of [cfg.code, ...Object.values(cfg.names), ...cfg.aliases]) {
        const folded = foldCountryKey(alias);
        assert.equal(parseCountryCode(alias), code);
        assert.match(
          sql,
          new RegExp(`WHEN '${folded}' THEN '${code}'`),
          `missing SQL country alias ${alias} → ${code}`,
        );
      }
    }
  });

  it("pins every folded region alias from lib/countries.ts in normalize_listing_region", () => {
    const expected = new Set<string>();
    for (const country of COUNTRY_CODES) {
      for (const sub of COUNTRIES[country].subdivisions) {
        for (const alias of [
          sub.code,
          ...Object.values(sub.names),
          ...sub.aliases,
        ]) {
          const folded = foldCountryKey(alias);
          if (!folded) continue;
          expected.add(`${country}|${sub.code}|${folded}`);
          assert.equal(resolveRegionCode(country, alias), sub.code);
          assert.match(
            sql,
            new RegExp(`\\('${country}', '${sub.code}', '${folded}'\\)`),
            `missing SQL region alias ${country}/${sub.code} ${alias} → ${folded}`,
          );
        }
      }
    }
    const tuples = [
      ...sql.matchAll(/\('([A-Z]{2})', '([A-Z]{2,3})', '([a-z0-9]+)'\)/g),
    ];
    assert.equal(
      tuples.length,
      expected.size,
      `SQL region alias tuple count ${tuples.length} != TS folded alias count ${expected.size}`,
    );
    assert.doesNotMatch(sql, /\('MX', 'CMX', 'mexico'\)/);
    assert.match(sql, /\('MX', 'MEX', 'mexico'\)/);
    assert.equal(resolveRegionCode("MX", "México"), "MEX");
    assert.equal(resolveRegionCode("MX", "Mexico"), "MEX");
  });

  it("pins postal helpers used by schema tests", () => {
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.normalize_listing_postal/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.is_valid_listing_postal/);
    assert.match(
      sql,
      /\^\[ABCEGHJ-NPRSTVXY\]\[0-9\]\[ABCEGHJ-NPRSTV-Z\]\[0-9\]\[ABCEGHJ-NPRSTV-Z\]\[0-9\]\$/,
    );
    assert.match(sql, /\^\[0-9\]\{5\}\$/);
    assert.match(sql, /\^\[0-9\]\{9\}\$/);
    assert.match(sql, /\^\[A-Z0-9\]\{3\}\[ -\]\?\[A-Z0-9\]\{3\}\$/);
    assert.match(sql, /\^\[0-9\]\{5\}\(\[ -\]\?\[0-9\]\{4\}\)\?\$/);
    assert.doesNotMatch(sql, /regexp_replace\(v_raw, '\[\^A-Za-z0-9\]'/);
    assert.doesNotMatch(sql, /regexp_replace\(v_raw, '\[\^0-9\]'/);
  });

  it("uses SECURITY INVOKER for the listing-location trigger", () => {
    assert.match(
      sql,
      /CREATE OR REPLACE FUNCTION public\.campgrounds_normalize_listing_location\(\)[\s\S]*?SECURITY INVOKER/,
    );
    assert.doesNotMatch(
      sql,
      /CREATE OR REPLACE FUNCTION public\.campgrounds_normalize_listing_location\(\)[\s\S]*?SECURITY DEFINER/,
    );
    assert.match(sql, /SET search_path = ''/);
  });

  it("ships a SQL smoke covering country, region, and postal checks", () => {
    const smoke = readFileSync(smokePath, "utf8");
    assert.match(smoke, /normalize_listing_country/);
    assert.match(smoke, /normalize_listing_region/);
    assert.match(smoke, /normalize_listing_postal\('CA', 'v6b1a1'\) IS NULL/);
    assert.match(smoke, /country_invalid/);
    assert.match(smoke, /region_invalid/);
    assert.match(smoke, /GET STACKED DIAGNOSTICS/);
    assert.match(smoke, /PG_EXCEPTION_DETAIL/);
  });
});

describe("search country filter SQL (issue 194 slice 2)", () => {
  const migration = readFileSync(
    join(root, "supabase/migrations/20261224040000_search_filter_country.sql"),
    "utf8",
  );
  const getCampgrounds = readFileSync(
    join(root, "data/campgrounds/get-campgrounds.ts"),
    "utf8",
  );

  it("filters both search RPCs by country before the result limit", () => {
    assert.match(migration, /filter_country text DEFAULT NULL::text/);
    assert.match(migration, /c\.country = p\.country_norm/);
    assert.match(migration, /c\.country = o\.country_norm/);
    assert.match(
      migration,
      /20261224040000_search_filter_country|filter_country/,
    );
    assert.equal(
      migration.split("filter_country text DEFAULT NULL::text").length - 1,
      2,
    );
  });

  it("passes the parsed country into both search RPCs", () => {
    assert.equal(getCampgrounds.split("filter_country: countryCode").length - 1, 2);
  });
});
