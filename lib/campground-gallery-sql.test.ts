import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PARK_MEDIA_MAX_CAMPGROUND_PHOTOS } from "./park-media";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = join(
  root,
  "supabase/migrations/20261223011500_campground_gallery_slice1.sql",
);
const sqlTestPath = join(root, "supabase/tests/campground_gallery.sql");

describe("campground gallery SQL (issue 163 slice 1)", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("adds campgrounds.photos with a 12-photo cap matching the TS constant", () => {
    assert.match(
      sql,
      /ADD COLUMN IF NOT EXISTS photos text\[\] NOT NULL DEFAULT '\{\}'::text\[\]/,
    );
    assert.match(sql, /campgrounds_photos_cap_chk/);
    assert.match(
      sql,
      new RegExp(
        `cardinality\\(photos\\) <= ${PARK_MEDIA_MAX_CAMPGROUND_PHOTOS}`,
      ),
    );
    assert.match(
      sql,
      new RegExp(
        `c_max constant integer := ${PARK_MEDIA_MAX_CAMPGROUND_PHOTOS}`,
      ),
    );
  });

  it("validates park-scoped gallery URLs for non-platform updates", () => {
    assert.match(sql, /DETAIL = 'photos_invalid'/);
    assert.match(sql, /\/gallery\/\[\^\/\?#%\[:space:\]\]\+\$/);
    assert.match(sql, /NEW\.photos IS DISTINCT FROM OLD\.photos/);
    assert.match(sql, /NOT \(v_trusted OR v_platform\)/);
    assert.match(sql, /v_photo = ANY \(coalesce\(OLD\.photos, '\{\}'::text\[\]\)\)/);
    assert.match(sql, /%2e\|%2f\|%5c/);
  });

  it("adds atomic append/remove RPCs with a cap marker", () => {
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.append_campground_photo/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.remove_campground_photo/);
    assert.match(sql, /park_media_campground_photos_at_cap/);
    assert.match(sql, /restrict_campground_updates/);
    assert.match(
      sql,
      /NOT public\._campy_is_trusted_profile_writer\(\)/,
    );
    assert.match(sql, /v_url = ANY \(coalesce\(c\.photos, '\{\}'::text\[\]\)\)/);
    assert.match(sql, /park_media_campground_photo_invalid/);
    assert.match(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.append_campground_photo\(uuid, text\)/,
    );
  });

  it("includes campgrounds.photos in orphan referenced URLs", () => {
    assert.match(
      sql,
      /CROSS JOIN LATERAL unnest\(coalesce\(c\.photos, '\{\}'::text\[\]\)\) AS p\(photo\)/,
    );
    assert.match(
      sql,
      /campgrounds\.cover_photo \/ campgrounds\.photos \/ sites\.photos/,
    );
  });

  it("ships a SQL fixture covering validation, cap, and orphan exclusion", () => {
    const fixture = readFileSync(sqlTestPath, "utf8");
    assert.match(fixture, /park_media_campground_photo_invalid/);
    assert.match(fixture, /park_media_campground_photos_at_cap/);
    assert.match(fixture, /park_media_referenced_url_paths/);
    assert.match(fixture, /campgrounds\.photos/);
    assert.match(fixture, /SESSION AUTHORIZATION authenticated/);
    assert.match(fixture, /photos_invalid/);
    assert.match(fixture, /gallery-foreign-a/);
    assert.match(fixture, /SET active = NOT v_active/);
    assert.match(fixture, /%2e%2e/);
    assert.match(fixture, /duplicated an already stored URL/);
  });
});
