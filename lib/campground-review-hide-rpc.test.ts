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

/** Slice one CREATE OR REPLACE FUNCTION … $$; body from a migration. */
function functionBody(sql: string, name: string): string {
  const re = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$\\$;`,
  );
  const m = sql.match(re);
  assert.ok(m, `expected CREATE OR REPLACE FUNCTION public.${name}(…)`);
  return m[0]!;
}

describe("canonical set_campground_review_hidden migration", () => {
  it("keeps hide_rate_limited, role unhide gate, L2.4a rehide gate, scoped reopen, elevated dismiss", () => {
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.set_campground_review_hidden\(/,
    );
    const body = functionBody(sql, "set_campground_review_hidden");

    assert.match(body, /DETAIL = 'hide_rate_limited'/);
    assert.match(body, /DETAIL = 'cannot_unhide_elevated_hide'/);
    assert.match(body, /DETAIL = 'cannot_unhide_others_hide'/);
    assert.match(body, /DETAIL = 'cannot_hide_elevated_unhide'/);
    assert.match(body, /v_hidden_by_role IS DISTINCT FROM 'owner'/);
    // L2.4a: stamp on elevated unhide; clear stamp on hide; gate non-elevated.
    assert.match(body, /WHEN v_caller_elevated THEN now\(\)/);
    assert.match(
      body,
      /public\._campy_owner_hide_blocked\(v_elevated_unhide_at,\s*v_caller_elevated\)/,
    );
    assert.match(
      body,
      /public\._campy_owner_unhide_allowed\(\s*v_hidden_by,\s*v_hidden_by_role,\s*v_uid,\s*v_caller_elevated\s*\)/,
    );
    assert.match(
      body,
      /hidden_by_role = CASE[\s\S]*?END,\s*(--[^\n]*\n\s*)*elevated_unhide_at = NULL,\s*updated_at = now\(\)\s*WHERE r\.id = p_review_id\s*AND r\.hidden_at IS NULL/,
    );
    assert.match(body, /f\.created_at <= v_hidden_at/);
    assert.match(
      body,
      /IF v_caller_elevated THEN[\s\S]*?status = 'dismissed'[\s\S]*?source = 'report'/,
    );
  });
});

describe("canonical dismiss_campground_review_flags migration", () => {
  it("stamps elevated_unhide_at only when review is visible", () => {
    const sql = latestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.dismiss_campground_review_flags\(/,
    );
    const body = functionBody(sql, "dismiss_campground_review_flags");

    assert.match(body, /is_support_admin\(\)/);
    assert.match(body, /FOR UPDATE/);
    assert.match(body, /elevated_unhide_at = now\(\)/);
    assert.match(body, /campy\.review_moderate/);
    assert.match(
      body,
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
    const body = functionBody(sql, "campground_reviews_before_write");

    assert.match(
      body,
      /v_uid IS NOT DISTINCT FROM OLD\.user_id[\s\S]*?NEW\.edited_at := now\(\);\s*(--[^\n]*\n\s*)?NEW\.elevated_unhide_at := NULL;\s*END IF;/,
    );
  });
});

describe("canonical review moderation caps migration", () => {
  it("ships shared helpers + DEFINER caps RPC; drops legacy can_hide/can_unhide", () => {
    const tip = readFileSync(
      join(MIGRATIONS_DIR, "20261206202628_review_moderation_caps.sql"),
      "utf8",
    );
    const fix = latestMigrationMatching(
      /DROP FUNCTION IF EXISTS public\.campground_reviews_can_hide\(uuid\[\]\)/,
    );

    const hideBlocked = functionBody(
      latestMigrationMatching(
        /CREATE OR REPLACE FUNCTION public\._campy_owner_hide_blocked\(/,
      ),
      "_campy_owner_hide_blocked",
    );
    assert.match(hideBlocked, /\bIMMUTABLE\b/);
    assert.match(hideBlocked, /SET search_path = ''/);
    assert.match(
      tip,
      /REVOKE ALL ON FUNCTION public\._campy_owner_hide_blocked\(timestamptz, boolean\)\s+FROM anon/,
    );

    const unhideAllowed = functionBody(
      latestMigrationMatching(
        /CREATE OR REPLACE FUNCTION public\._campy_owner_unhide_allowed\(/,
      ),
      "_campy_owner_unhide_allowed",
    );
    assert.match(unhideAllowed, /\bIMMUTABLE\b/);
    assert.match(unhideAllowed, /SET search_path = ''/);
    assert.match(
      unhideAllowed,
      /hidden_by_role IS NOT DISTINCT FROM 'owner'/,
    );

    const caps = functionBody(
      latestMigrationMatching(
        /CREATE OR REPLACE FUNCTION public\.campground_reviews_moderation_caps\(/,
      ),
      "campground_reviews_moderation_caps",
    );
    assert.match(caps, /SECURITY DEFINER/);
    assert.match(caps, /SET search_path = ''/);
    assert.match(caps, /CAMPGROUND_REVIEWS_RPC_LIMIT_MAX/);
    assert.match(caps, /cardinality\(p_review_ids\) > 51/);
    assert.equal(CAMPGROUND_REVIEWS_RPC_LIMIT_MAX, 51);
    assert.match(
      caps,
      /NOT public\._campy_owner_hide_blocked\(r\.elevated_unhide_at,\s*v_elevated\)/,
    );
    assert.match(
      caps,
      /public\._campy_owner_unhide_allowed\(\s*r\.hidden_by,\s*r\.hidden_by_role,\s*v_uid,\s*v_elevated\s*\)/,
    );
    assert.match(
      tip,
      /REVOKE ALL ON FUNCTION public\.campground_reviews_moderation_caps\(uuid\[\]\)\s+FROM anon/,
    );
    assert.match(
      tip,
      /GRANT EXECUTE ON FUNCTION public\.campground_reviews_moderation_caps\(uuid\[\]\)/,
    );

    assert.match(
      fix,
      /DROP FUNCTION IF EXISTS public\.campground_reviews_can_hide\(uuid\[\]\)/,
    );
    assert.match(
      fix,
      /DROP FUNCTION IF EXISTS public\.campground_reviews_can_unhide\(uuid\[\]\)/,
    );
  });
});
