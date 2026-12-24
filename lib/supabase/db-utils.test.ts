import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PostgrestError } from "@supabase/supabase-js";
import { DbErrorCode } from "../errors";
import {
  handleUnexpectedError,
  isPostgrestError,
  mapPostgrestError,
} from "./db-utils";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const LEAKY_KEYS = [
  "stack",
  "message",
  "hint",
  "details",
  "errno",
  "syscall",
  "hostname",
  "address",
  "port",
  "cause",
] as const;

function assertNoInternalLeak(result: unknown): void {
  const json = JSON.stringify(result);
  for (const key of LEAKY_KEYS) {
    // `details` is the ActionResult field name; only forbid nested Postgres `details`.
    if (key === "details") {
      assert.equal(
        /"details"\s*:\s*"[^"]+"/.test(json),
        false,
        `serialized result must not include Postgres details string: ${json}`,
      );
      continue;
    }
    assert.equal(
      json.includes(`"${key}"`),
      false,
      `serialized result must not include "${key}": ${json}`,
    );
  }
}

function assertSafeFailure(
  result: ReturnType<typeof handleUnexpectedError>,
  errorCode: string,
): void {
  assert.equal(result.success, false);
  if (result.success) return;

  assert.equal(result.errorCode, errorCode);
  assert.ok(result.details);
  assert.equal(Object.keys(result.details!).sort().join(","), "errorId");
  assert.match(String(result.details!.errorId), UUID_RE);
  assertNoInternalLeak(result);
}

describe("isPostgrestError", () => {
  it("accepts PostgrestError instances and plain PostgREST shapes", () => {
    assert.equal(
      isPostgrestError(
        new PostgrestError({
          message: "duplicate",
          details: "Key (name)=(x) already exists",
          hint: "",
          code: "23505",
        }),
      ),
      true,
    );
    assert.equal(
      isPostgrestError({
        code: "23505",
        message: "duplicate",
        details: "Key (name)=(x) already exists",
        hint: "",
      }),
      true,
    );
  });

  it("accepts plain PostgREST bodies with null details/hint", () => {
    assert.equal(
      isPostgrestError({
        code: "42501",
        message: "new row violates row-level security policy",
        details: null,
        hint: null,
      }),
      true,
    );
  });

  it("rejects Node-style coded errors that only have code+message", () => {
    assert.equal(
      isPostgrestError({
        code: "ECONNREFUSED",
        message: "connect ECONNREFUSED 127.0.0.1:54321",
        errno: -61,
        syscall: "connect",
        address: "127.0.0.1",
        port: 54321,
      }),
      false,
    );
  });
});

describe("handleUnexpectedError", () => {
  it("returns only a mapped code + errorId for plain Errors (no stack/message)", () => {
    const result = handleUnexpectedError(new Error("boom — secret path /tmp/x"));
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });

  it("treats Node-style ECONNREFUSED as unexpected, not PostgREST", () => {
    const result = handleUnexpectedError({
      code: "ECONNREFUSED",
      message: "connect ECONNREFUSED 127.0.0.1:54321",
      errno: -61,
      syscall: "connect",
      address: "127.0.0.1",
      port: 54321,
    });
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });

  it("routes real PostgREST shapes through mapPostgrestError", () => {
    const result = handleUnexpectedError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "sites_name_campground_id_key"',
      details: "Key (name, campground_id)=(A1, 3f2a…) already exists",
      hint: "",
    });
    assertSafeFailure(result, DbErrorCode.DB_DUPLICATE_VALUE);
  });

  it("maps RLS plain JSON with null details/hint to DB_PERMISSION_DENIED", () => {
    const result = handleUnexpectedError({
      code: "42501",
      message: "new row violates row-level security policy for table \"campgrounds\"",
      details: null,
      hint: null,
    });
    assertSafeFailure(result, DbErrorCode.DB_PERMISSION_DENIED);
  });

  it("maps PGRST116 with 0-row details to DB_NOT_FOUND", () => {
    const result = mapPostgrestError({
      code: "PGRST116",
      message: "JSON object requested, multiple (or no) rows returned",
      details: "The result contains 0 rows",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_NOT_FOUND);
  });

  it("maps PGRST116 with multiple-row details to DB_UNHANDLED_DATABASE_ERROR", () => {
    const result = mapPostgrestError({
      code: "PGRST116",
      message: "JSON object requested, multiple (or no) rows returned",
      details: "The result contains 2 rows",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });

  it("maps PGRST116 with missing details to DB_UNHANDLED_DATABASE_ERROR", () => {
    const result = mapPostgrestError({
      code: "PGRST116",
      message: "JSON object requested, multiple (or no) rows returned",
      details: null,
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });

  it("logs an allowlisted cause summary for fetch failures", () => {
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };

    try {
      const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:54321"), {
        code: "ECONNREFUSED",
      });
      const err = new TypeError("fetch failed", { cause });
      const result = handleUnexpectedError(err);
      assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);

      assert.ok(logged.length >= 1);
      const payload = logged[0]![1] as Record<string, unknown>;
      assert.equal(payload.name, "TypeError");
      assert.equal(payload.message, "fetch failed");
      assert.deepEqual(payload.cause, {
        name: "Error",
        message: "connect ECONNREFUSED 127.0.0.1:54321",
        code: "ECONNREFUSED",
      });
      assert.equal("headers" in payload, false);
    } finally {
      console.error = original;
    }
  });
});

describe("mapPostgrestError", () => {
  it("maps known codes without spreading Postgres message/details/hint", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message:
          'duplicate key value violates unique constraint "sites_name_campground_id_key"',
        details: "Key (name, campground_id)=(A1, 3f2a…) already exists",
        hint: "Check unique indexes",
        code: "23505",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_DUPLICATE_VALUE);
  });

  it("maps exclusion_violation 23P01 to DB_DATES_UNAVAILABLE for bookings_no_overlap", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "conflicting key value violates exclusion constraint \"bookings_no_overlap\"",
        details: "Key (site_id, daterange)=(…, …) conflicts with existing key …",
        hint: "",
        code: "23P01",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_DATES_UNAVAILABLE);
  });

  it("maps exclusion_violation 23P01 to DB_AVAILABILITY_BLOCK_OVERLAP for site blocks", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message:
          'conflicting key value violates exclusion constraint "site_availability_blocks_no_overlap"',
        details: "Key (site_id, daterange)=(…, …) conflicts with existing key …",
        hint: "",
        code: "23P01",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_AVAILABILITY_BLOCK_OVERLAP);
  });

  it("maps exclusion_violation 23P01 to DB_SEASON_OVERLAP for active seasons", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message:
          'conflicting key value violates exclusion constraint "campground_seasons_active_no_overlap"',
        details: "Key (campground_id, daterange)=(…, …) conflicts with existing key …",
        hint: "",
        code: "23P01",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_SEASON_OVERLAP);
  });

  it("maps 22023 renewal_deadline_passed to DB_SEASON_RENEWAL_DEADLINE_PASSED", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "renewal deadline has passed",
        details: "renewal_deadline_passed",
        hint: "",
        code: "22023",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_SEASON_RENEWAL_DEADLINE_PASSED);
  });

  it("maps other exclusion_violation 23P01 to DB_UNHANDLED_DATABASE_ERROR", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "conflicting key value violates exclusion constraint \"other_excl\"",
        details: "Key (…) conflicts with existing key …",
        hint: "",
        code: "23P01",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });

  it("maps soft-deleted guest U0001 to DB_ACCOUNT_DELETED", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "Cannot book for a soft-deleted profile",
        details: "profiles.deleted_at is set",
        hint: "",
        code: "U0001",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_ACCOUNT_DELETED);
  });

  it("maps U0003 block-has-bookings to DB_AVAILABILITY_BLOCK_HAS_BOOKINGS", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "site_availability_blocks overlaps pending/confirmed booking",
        details: "",
        hint: "Cancel or adjust overlapping bookings before blocking these nights.",
        code: "U0003",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_AVAILABILITY_BLOCK_HAS_BOOKINGS);
  });

  it("maps U0004 booking-hits-block to DB_DATES_UNAVAILABLE", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message:
          "bookings conflict with site_availability_blocks (site_dates_blocked)",
        details: "",
        hint: "Choose dates that are not owner-blocked.",
        code: "U0004",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_DATES_UNAVAILABLE);
  });

  it("maps U0005 review-not-eligible to DB_REVIEW_NOT_ELIGIBLE", () => {
    const result = mapPostgrestError({
      code: "U0005",
      message: "campground_reviews booking not confirmed",
      details: "not_confirmed",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_REVIEW_NOT_ELIGIBLE);
  });

  it("maps U0005 owner_self_review to DB_REVIEW_OWN_PARK", () => {
    const result = mapPostgrestError({
      code: "U0005",
      message: "campground_reviews owner cannot review own park",
      details: "owner_self_review",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_REVIEW_OWN_PARK);
  });

  it("maps U0005 self_flag / not_flaggable to DB_REVIEW_FLAG_NOT_ALLOWED", () => {
    const self = mapPostgrestError({
      code: "U0005",
      message: "campground_review_flags cannot flag own review",
      details: "self_flag",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(self, DbErrorCode.DB_REVIEW_FLAG_NOT_ALLOWED);

    const hidden = mapPostgrestError({
      code: "U0005",
      message: "campground_review_flags review not flaggable",
      details: "not_flaggable",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(hidden, DbErrorCode.DB_REVIEW_FLAG_NOT_ALLOWED);
  });

  it("maps U0006 flag rate limit to DB_REVIEW_FLAG_RATE_LIMITED", () => {
    const result = mapPostgrestError({
      code: "U0006",
      message: "campground_review_flags rate limited",
      details: "flag_rate_limited",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_REVIEW_FLAG_RATE_LIMITED);
  });

  it("maps U0006 hide_rate_limited to DB_REVIEW_HIDE_RATE_LIMITED", () => {
    const result = mapPostgrestError({
      code: "U0006",
      message: "set_campground_review_hidden owner hide rate limited",
      details: "hide_rate_limited",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(result, DbErrorCode.DB_REVIEW_HIDE_RATE_LIMITED);
  });

  it("maps 42501 cannot_unhide_others_hide to DB_REVIEW_CANNOT_UNHIDE", () => {
    const others = mapPostgrestError({
      code: "42501",
      message: "set_campground_review_hidden cannot unhide another moderator hide",
      details: "cannot_unhide_others_hide",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(others, DbErrorCode.DB_REVIEW_CANNOT_UNHIDE);
  });

  it("maps 42501 cannot_unhide_elevated_hide to DB_REVIEW_CANNOT_UNHIDE_ELEVATED", () => {
    const elevated = mapPostgrestError({
      code: "42501",
      message: "set_campground_review_hidden cannot unhide elevated hide",
      details: "cannot_unhide_elevated_hide",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(elevated, DbErrorCode.DB_REVIEW_CANNOT_UNHIDE_ELEVATED);
  });

  it("maps 42501 cannot_hide_elevated_unhide to DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE", () => {
    const blocked = mapPostgrestError({
      code: "42501",
      message: "set_campground_review_hidden cannot hide after elevated unhide",
      details: "cannot_hide_elevated_unhide",
      hint: null,
    } as unknown as PostgrestError);
    assertSafeFailure(
      blocked,
      DbErrorCode.DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE,
    );
  });

  it("maps same-day turnover U0007 to DB_SAME_DAY_TURNOVER", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "bookings share a turnover day on this site",
        details: "same_day_turnover",
        hint: "This campground does not allow a checkout and a new arrival on the same day.",
        code: "U0007",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_SAME_DAY_TURNOVER);
  });

  it("maps pending hold cap U0002 to DB_TOO_MANY_PENDING_HOLDS", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "Too many open pending booking holds",
        details: "max_open_pending=3",
        hint: "",
        code: "U0002",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_TOO_MANY_PENDING_HOLDS);
  });

  it("maps unknown PostgREST codes to DB_UNHANDLED_DATABASE_ERROR safely", () => {
    const result = mapPostgrestError(
      new PostgrestError({
        message: "Row level security prevented the request",
        details: 'policy "campgrounds_select" on table campgrounds',
        hint: "Check RLS",
        code: "PGRST999",
      }),
    );
    assertSafeFailure(result, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });
});
