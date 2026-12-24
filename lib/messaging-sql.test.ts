import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MESSAGE_BODY_MAX } from "./messaging";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = join(
  root,
  "supabase/migrations/20261224030000_messaging_slice1.sql",
);
const paginationPath = join(
  root,
  "supabase/migrations/20261224080000_messaging_pagination.sql",
);
const smokePath = join(root, "supabase/tests/messaging_smoke.sql");

describe("messaging SQL (issue 191 slice 1)", () => {
  const sql = readFileSync(migrationPath, "utf8");
  const smoke = readFileSync(smokePath, "utf8");

  it("creates thread and message tables with RLS and SELECT-only grants", () => {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.message_threads/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.messages/);
    assert.match(sql, /ALTER TABLE public\.message_threads ENABLE ROW LEVEL SECURITY/);
    assert.match(sql, /ALTER TABLE public\.messages ENABLE ROW LEVEL SECURITY/);
    assert.match(sql, /GRANT SELECT ON TABLE public\.message_threads TO authenticated/);
    assert.match(sql, /GRANT SELECT ON TABLE public\.messages TO authenticated/);
    assert.doesNotMatch(sql, /GRANT INSERT ON TABLE public\.messages/);
  });

  it("scopes SELECT to the guest or park managers", () => {
    assert.match(sql, /guest_user_id = \(SELECT auth\.uid\(\)\)/);
    assert.match(sql, /can_manage_campground\(campground_id\)/);
    assert.match(sql, /can_access_message_thread/);
  });

  it("caps message bodies at the TypeScript constant", () => {
    assert.match(
      sql,
      new RegExp(`char_length\\(btrim\\(body\\)\\) BETWEEN 1 AND ${MESSAGE_BODY_MAX}`),
    );
  });

  it("keeps a local smoke covering other-guest and other-park denial", () => {
    assert.match(smoke, /other guest must not SELECT thread/);
    assert.match(smoke, /other park owner must not SELECT thread/);
    assert.match(smoke, /start_message_thread/);
    assert.match(smoke, /list_my_booking_parks/);
    assert.match(sql, /list_my_booking_parks/);
    assert.match(smoke, /ROLLBACK/);
  });

  it("marks a thread read only up to the rendered message", () => {
    assert.match(sql, /p_read_up_to timestamptz DEFAULT NULL/);
    assert.match(sql, /GREATEST\(/);
    assert.match(sql, /ON DELETE RESTRICT/);
    assert.match(sql, /NEW\.created_at >= t\.last_message_at/);
  });

  it("uses a migration timestamp after the countries postal-code migration", () => {
    assert.match(migrationPath, /20261224030000_messaging_slice1\.sql$/);
  });
});

describe("messaging SQL pagination (issue 216)", () => {
  const pagination = readFileSync(paginationPath, "utf8");
  const smoke = readFileSync(smokePath, "utf8");

  it("replaces unbounded list RPCs with keyset cursors and a hard limit", () => {
    assert.match(paginationPath, /20261224080000_messaging_pagination\.sql$/);
    assert.match(pagination, /DROP FUNCTION IF EXISTS public\.list_my_message_threads\(\)/);
    assert.match(
      pagination,
      /p_before_last_message_at timestamptz DEFAULT NULL/,
    );
    assert.match(pagination, /p_limit integer DEFAULT 25/);
    assert.match(pagination, /p_limit integer DEFAULT 50/);
    assert.match(pagination, /p_before_created_at timestamptz DEFAULT NULL/);
    assert.match(pagination, /p_limit must be between 1 and 100/);
    assert.match(pagination, /ORDER BY t\.last_message_at DESC NULLS LAST, t\.id DESC/);
    assert.match(pagination, /p_after_created_at/);
    assert.match(
      pagination,
      /\(m\.created_at, m\.id\) > \(p_after_created_at, p_after_id\)/,
    );
    assert.match(
      pagination,
      /\(m\.created_at, m\.id\) < \(p_before_created_at, p_before_id\)/,
    );
  });

  it("covers inbox cursor boundaries, ties, end-of-list, and message cursors", () => {
    assert.match(smoke, /inbox pagination cursor boundary/);
    assert.match(smoke, /inbox pagination tie-break/);
    assert.match(smoke, /inbox pagination end of list/);
    assert.match(smoke, /inbox NULL cursor/);
    assert.match(smoke, /before timestamp without id/);
    assert.match(smoke, /partial after cursor/);
    assert.match(smoke, /combined forward and backward cursors/);
    assert.match(smoke, /thread messages backward cursor/);
    assert.match(smoke, /thread messages forward cursor/);
  });
});
