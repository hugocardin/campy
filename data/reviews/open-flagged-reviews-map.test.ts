import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { join } from "node:path";
import { OPEN_FLAGGED_CONTEXT_LIMIT } from "@/lib/campground-reviews";
import {
  finiteOr,
  toGroup,
  toHiddenByRole,
  toOpenFlag,
  type ListRow,
} from "./open-flagged-reviews-map";

const FLAG_ID = "11111111-1111-4111-8111-111111111111";
const REVIEW_ID = "22222222-2222-4222-8222-222222222222";
const CAMPGROUND_ID = "33333333-3333-4333-8333-333333333333";
const ACTIONED_ID = "44444444-4444-4444-8444-444444444444";

describe("toOpenFlag (#122)", () => {
  it("maps open report and actioned report", () => {
    const open = toOpenFlag({
      id: FLAG_ID,
      reason: "spam",
      isOwnerFlag: false,
      createdAt: "2026-12-06T00:00:00.000Z",
      status: "open",
      source: "report",
    });
    assert.deepEqual(open, {
      id: FLAG_ID,
      reason: "spam",
      isOwnerFlag: false,
      createdAt: "2026-12-06T00:00:00.000Z",
      status: "open",
      source: "report",
    });

    const actioned = toOpenFlag({
      id: FLAG_ID,
      reason: "spam",
      isOwnerFlag: true,
      createdAt: "2026-12-06T00:00:00.000Z",
      status: "actioned",
      source: "report",
    });
    assert.equal(actioned?.status, "actioned");
    assert.equal(actioned?.source, "report");
    assert.equal(actioned?.isOwnerFlag, true);
  });

  it("maps owner_hide_audit", () => {
    const flag = toOpenFlag({
      id: FLAG_ID,
      reason: "Off-topic",
      isOwnerFlag: true,
      createdAt: "2026-12-06T00:00:00.000Z",
      status: "open",
      source: "owner_hide_audit",
    });
    assert.equal(flag?.source, "owner_hide_audit");
  });

  it("fails closed on unknown status or source", () => {
    assert.equal(
      toOpenFlag({
        id: FLAG_ID,
        reason: "spam",
        createdAt: "2026-12-06T00:00:00.000Z",
        status: "dismissed",
        source: "report",
      }),
      null,
    );
    assert.equal(
      toOpenFlag({
        id: FLAG_ID,
        reason: "spam",
        createdAt: "2026-12-06T00:00:00.000Z",
        status: "open",
        source: "weird",
      }),
      null,
    );
    assert.equal(
      toOpenFlag({
        id: FLAG_ID,
        reason: "spam",
        createdAt: "2026-12-06T00:00:00.000Z",
      }),
      null,
    );
  });
});

describe("finiteOr (#122)", () => {
  it("falls back on null/undefined/NaN", () => {
    assert.equal(finiteOr(null, 7), 7);
    assert.equal(finiteOr(undefined, 7), 7);
    assert.equal(finiteOr(Number.NaN, 7), 7);
    assert.equal(finiteOr("x", 7), 7);
    assert.equal(finiteOr(3, 7), 3);
    assert.equal(finiteOr("4", 7), 4);
  });
});

describe("toHiddenByRole (#103d)", () => {
  it("maps owner and elevated; fails closed otherwise", () => {
    assert.equal(toHiddenByRole("owner"), "owner");
    assert.equal(toHiddenByRole("elevated"), "elevated");
    assert.equal(toHiddenByRole(null), null);
    assert.equal(toHiddenByRole(undefined), null);
    assert.equal(toHiddenByRole("admin"), null);
    assert.equal(toHiddenByRole(""), null);
  });
});

describe("toGroup (#122)", () => {
  const baseRow: ListRow = {
    review_id: REVIEW_ID,
    campground_id: CAMPGROUND_ID,
    campground_name: "Park",
    rating: 2,
    body: "Meh",
    author_display_name: "Alex",
    review_created_at: "2026-12-01T00:00:00.000Z",
    hidden_at: "2026-12-06T01:00:00.000Z",
    hidden_by_role: "owner",
    flag_count: 1,
    has_owner_flag: true,
    latest_flag_at: "2026-12-06T01:00:00.000Z",
    context_flag_count: 3,
    flags: [
      {
        id: FLAG_ID,
        reason: "Owner hide",
        isOwnerFlag: true,
        createdAt: "2026-12-06T01:00:00.000Z",
        status: "open",
        source: "owner_hide_audit",
      },
      {
        id: ACTIONED_ID,
        reason: "Abusive",
        isOwnerFlag: false,
        createdAt: "2026-12-05T00:00:00.000Z",
        status: "actioned",
        source: "report",
      },
      {
        id: "bad",
        reason: "drop me",
        createdAt: "2026-12-05T00:00:00.000Z",
        status: "dismissed",
        source: "report",
      },
    ],
  };

  it("keeps valid flags and uses context_flag_count", () => {
    const group = toGroup(baseRow);
    assert.ok(group);
    assert.equal(group.flags.length, 2);
    assert.equal(group.flagCount, 1);
    assert.equal(group.contextFlagCount, 3);
    assert.equal(group.hasOwnerFlag, true);
    assert.equal(group.hiddenByRole, "owner");
  });

  it("falls back flagCount and contextFlagCount when null", () => {
    const group = toGroup({
      ...baseRow,
      flag_count: Number.NaN,
      context_flag_count: null,
    });
    assert.equal(group?.flagCount, 1);
    // one actioned flag in the fixture
    assert.equal(group?.contextFlagCount, 1);
  });

  it("maps elevated role and drops unknown role", () => {
    assert.equal(
      toGroup({ ...baseRow, hidden_by_role: "elevated" })?.hiddenByRole,
      "elevated",
    );
    assert.equal(
      toGroup({ ...baseRow, hidden_by_role: "weird" })?.hiddenByRole,
      null,
    );
    assert.equal(
      toGroup({ ...baseRow, hidden_by_role: null })?.hiddenByRole,
      null,
    );
  });

  it("OPEN_FLAGGED_CONTEXT_LIMIT matches SQL v_context_cap", () => {
    // Pin list RPC contract in the role-at-hide mig (tip until a later
    // list rewrite). Tighter than /hidden_by_role/ so ALTER-only drift fails.
    const sql = readFileSync(
      join(
        process.cwd(),
        "supabase/migrations/20261206043719_role_at_hide_column.sql",
      ),
      "utf8",
    );
    assert.match(
      sql,
      new RegExp(`v_context_cap integer := ${OPEN_FLAGGED_CONTEXT_LIMIT};`),
    );
    assert.match(sql, /hidden_at timestamptz,\s*hidden_by_role text,/);
  });
});
