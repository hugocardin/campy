import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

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
      /NOT v_caller_elevated\s+AND v_elevated_unhide_at IS NOT NULL/,
    );
    assert.match(
      sql,
      /IF p_hide THEN[\s\S]*?elevated_unhide_at = NULL[\s\S]*?ELSE/,
    );
    assert.match(sql, /f\.created_at <= v_hidden_at/);
    assert.match(
      sql,
      /IF v_caller_elevated THEN[\s\S]*?status = 'dismissed'[\s\S]*?source = 'report'/,
    );
  });
});

describe("canonical dismiss_campground_review_flags migration", () => {
  it("stamps elevated_unhide_at on support dismiss (keep visible)", () => {
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.dismiss_campground_review_flags\(/,
    );

    assert.match(sql, /is_support_admin\(\)/);
    assert.match(sql, /elevated_unhide_at = now\(\)/);
    assert.match(sql, /campy\.review_moderate/);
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
