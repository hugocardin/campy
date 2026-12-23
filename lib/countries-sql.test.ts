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

  it("pins every configured subdivision code in normalize_listing_region", () => {
    for (const country of COUNTRY_CODES) {
      for (const sub of COUNTRIES[country].subdivisions) {
        assert.equal(resolveRegionCode(country, sub.code), sub.code);
        assert.match(
          sql,
          new RegExp(`\\('${country}', '${sub.code}',`),
          `missing SQL region ${country}/${sub.code}`,
        );
      }
    }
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
  });

  it("ships a SQL smoke covering country, region, and postal checks", () => {
    const smoke = readFileSync(smokePath, "utf8");
    assert.match(smoke, /normalize_listing_country/);
    assert.match(smoke, /normalize_listing_region/);
    assert.match(smoke, /is_valid_listing_postal/);
    assert.match(smoke, /country_invalid/);
    assert.match(smoke, /region_invalid/);
  });
});
