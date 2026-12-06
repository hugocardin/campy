import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toGroup, toOpenFlag, type ListRow } from "./open-flagged-reviews-map";

const FLAG_ID = "11111111-1111-4111-8111-111111111111";
const REVIEW_ID = "22222222-2222-4222-8222-222222222222";
const CAMPGROUND_ID = "33333333-3333-4333-8333-333333333333";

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
        id: "44444444-4444-4444-8444-444444444444",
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
  });

  it("falls back flagCount with ??-style finite check", () => {
    const group = toGroup({
      ...baseRow,
      flag_count: Number.NaN,
      context_flag_count: null,
      flags: [
        {
          id: FLAG_ID,
          reason: "x",
          createdAt: "2026-12-06T01:00:00.000Z",
          status: "open",
          source: "report",
        },
      ],
    });
    assert.equal(group?.flagCount, 1);
    assert.equal(group?.contextFlagCount, 0);
  });
});
