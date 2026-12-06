import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CAMPGROUND_REVIEWS_RPC_LIMIT_MAX } from "@/lib/campground-reviews";

const MIGRATIONS_DIR = join(process.cwd(), "supabase/migrations");

/** Latest migration whose body matches `pattern` (filename-sorted). */
function latestMigrationMatching(pattern: RegExp): string {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  let latest: string | null = null;
  for (const name of files) {
    const body = readFileSync(join(MIGRATIONS_DIR, name), "utf8");
    if (pattern.test(body)) {
      latest = body;
    }
  }
  assert.ok(latest, `expected a migration matching ${pattern}`);
  return latest!;
}

describe("canonical set_campground_review_hidden migration", () => {
  it("keeps hide_rate_limited, role unhide gate, L2.4a rehide gate, scoped reopen, elevated dismiss", () => {
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.set_campground_review_hidden\(/,
    );

    assert.match(sql, /DETAIL = 'hide_rate_limited'/);
    assert.match(sql, /DETAIL = 'cannot_unhide_elevated_hide'/);
    assert.match(sql, /DETAIL = 'cannot_unhide_others_hide'/);
    assert.match(sql, /DETAIL = 'cannot_hide_elevated_unhide'/);
    assert.match(sql, /v_hidden_by_role IS DISTINCT FROM 'owner'/);
    // L2.4a: stamp on elevated unhide; clear stamp on hide; gate non-elevated.
    assert.match(sql, /WHEN v_caller_elevated THEN now\(\)/);
    assert.match(
      sql,
      /public\._campy_owner_hide_blocked\(v_elevated_unhide_at,\s*v_caller_elevated\)/,
    );
    assert.match(
      sql,
      /hidden_by_role = CASE[\s\S]*?END,\s*(--[^\n]*\n\s*)*elevated_unhide_at = NULL,\s*updated_at = now\(\)\s*WHERE r\.id = p_review_id\s*AND r\.hidden_at IS NULL/,
    );
    assert.match(sql, /f\.created_at <= v_hidden_at/);
    assert.match(
      sql,
      /IF v_caller_elevated THEN[\s\S]*?status = 'dismissed'[\s\S]*?source = 'report'/,
    );
  });
});

describe("canonical dismiss_campground_review_flags migration", () => {
  it("stamps elevated_unhide_at only when review is visible", () => {
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.dismiss_campground_review_flags\(/,
    );

    assert.match(sql, /is_support_admin\(\)/);
    assert.match(sql, /FOR UPDATE/);
    assert.match(sql, /elevated_unhide_at = now\(\)/);
    assert.match(sql, /campy\.review_moderate/);
    assert.match(
      sql,
      /WHERE r\.id = p_review_id\s+AND r\.hidden_at IS NULL/,
    );
  });
});

describe("canonical campground_reviews_before_write migration", () => {
  it("clears elevated_unhide_at only on guest content edit", () => {
    // Require CREATE OR REPLACE (not COMMENT ON FUNCTION in a later stamp).
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.campground_reviews_before_write\(/,
    );

    assert.match(
      sql,
      /v_uid IS NOT DISTINCT FROM OLD\.user_id[\s\S]*?NEW\.edited_at := now\(\);\s*(--[^\n]*\n\s*)?NEW\.elevated_unhide_at := NULL;\s*END IF;/,
    );
  });
});

describe("canonical campground_reviews_can_unhide migration", () => {
  it("gates owner unhide on hidden_by_role = owner", () => {
    const sql = latestMigrationMatching(
      /FUNCTION public\.campground_reviews_can_unhide\(/,
    );

    assert.match(
      sql,
      /hidden_by_role IS NOT DISTINCT FROM 'owner'/,
    );
    assert.match(sql, /is_support_admin\(\)/);
  });
});

describe("canonical campground_reviews_can_hide migration", () => {
  it("gates elevated-approval stamp via shared helper", () => {
    const tip = readFileSync(
      join(
        MIGRATIONS_DIR,
        "20261206055950_campground_review_can_hide.sql",
      ),
      "utf8",
    );
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.campground_reviews_can_hide\(/,
    );

    assert.match(sql, /SECURITY DEFINER/);
    assert.match(sql, /SET search_path = ''/);
    assert.match(
      tip,
      /REVOKE ALL ON FUNCTION public\.campground_reviews_can_hide\(uuid\[\]\) FROM anon/,
    );
    assert.match(
      tip,
      /GRANT EXECUTE ON FUNCTION public\.campground_reviews_can_hide\(uuid\[\]\)/,
    );
    assert.match(sql, /is_support_admin\(\)/);
    assert.match(
      sql,
      /NOT public\._campy_owner_hide_blocked\(r\.elevated_unhide_at,\s*v_elevated\)/,
    );
    assert.match(sql, /AND r\.hidden_at IS NULL/);
    assert.match(sql, /can_moderate_campground_reviews/);
    assert.match(sql, /CAMPGROUND_REVIEWS_RPC_LIMIT_MAX/);
    assert.match(sql, /cardinality\(p_review_ids\) > 51/);
    assert.equal(CAMPGROUND_REVIEWS_RPC_LIMIT_MAX, 51);
    assert.match(sql, /Does not check hide_rate_limited/);
  });
});

describe("canonical review moderation caps migration", () => {
  it("ships shared owner-hide-blocked + single 51-cap caps RPC", () => {
    const tip = readFileSync(
      join(MIGRATIONS_DIR, "20261206202628_review_moderation_caps.sql"),
      "utf8",
    );

    assert.match(
      tip,
      /CREATE OR REPLACE FUNCTION public\._campy_owner_hide_blocked\(/,
    );
    assert.match(tip, /IMMUTABLE/);
    assert.match(
      tip,
      /REVOKE ALL ON FUNCTION public\._campy_owner_hide_blocked\(timestamptz, boolean\)\s+FROM anon/,
    );
    assert.match(
      tip,
      /CREATE OR REPLACE FUNCTION public\.campground_reviews_moderation_caps\(/,
    );
    assert.match(tip, /SECURITY DEFINER/);
    assert.match(tip, /SET search_path = ''/);
    assert.match(
      tip,
      /REVOKE ALL ON FUNCTION public\.campground_reviews_moderation_caps\(uuid\[\]\)\s+FROM anon/,
    );
    assert.match(
      tip,
      /GRANT EXECUTE ON FUNCTION public\.campground_reviews_moderation_caps\(uuid\[\]\)/,
    );
    assert.match(tip, /CAMPGROUND_REVIEWS_RPC_LIMIT_MAX/);
    assert.match(tip, /cardinality\(p_review_ids\) > 51/);
    assert.equal(CAMPGROUND_REVIEWS_RPC_LIMIT_MAX, 51);
    assert.match(
      tip,
      /NOT public\._campy_owner_hide_blocked\(r\.elevated_unhide_at,\s*v_elevated\)/,
    );
    assert.match(
      tip,
      /hidden_by_role IS NOT DISTINCT FROM 'owner'/,
    );
    assert.match(tip, /Does not check hide_rate_limited/);

    const setHidden = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.set_campground_review_hidden\(/,
    );
    assert.match(
      setHidden,
      /public\._campy_owner_hide_blocked\(v_elevated_unhide_at,\s*v_caller_elevated\)/,
    );
    assert.match(setHidden, /DETAIL = 'cannot_hide_elevated_unhide'/);
  });
});
