import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CommonErrorCode, DbErrorCode } from "@/lib/errors";
import { isAccountDeletedResult } from "./account-deleted-result";
import type { PostgrestError } from "@supabase/supabase-js";
import {
  mapCreateBookingRpcError,
  parseOverCapacityMaxHint,
} from "./create-rpc-error";

function pgError(
  partial: Partial<PostgrestError> & Pick<PostgrestError, "code" | "message">,
): PostgrestError {
  return {
    details: "",
    hint: "",
    ...partial,
  } as PostgrestError;
}

describe("parseOverCapacityMaxHint", () => {
  it("parses digit HINT", () => {
    assert.equal(parseOverCapacityMaxHint("4"), 4);
    assert.equal(parseOverCapacityMaxHint(" 6 "), 6);
  });

  it("rejects junk", () => {
    assert.equal(parseOverCapacityMaxHint(undefined), undefined);
    assert.equal(parseOverCapacityMaxHint(""), undefined);
    assert.equal(parseOverCapacityMaxHint("4 guests"), undefined);
    assert.equal(parseOverCapacityMaxHint("-1"), undefined);
  });
});

describe("mapCreateBookingRpcError", () => {
  it("maps over_capacity to guests field and HINT max", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: exceeds site max guests",
        details: "over_capacity",
        hint: "4",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
    assert.equal(result.details?.field, "guests");
    assert.equal(result.details?.reason, "over_capacity");
    assert.equal(result.details?.max, 4);
  });

  it("maps over_capacity without HINT", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: exceeds site max guests",
        details: "over_capacity",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.details?.reason, "over_capacity");
    assert.equal(result.details?.max, undefined);
  });

  it("maps invalid_guests to guests field", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: invalid guest count",
        details: "invalid_guests",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
    assert.equal(result.details?.field, "guests");
    assert.equal(result.details?.reason, "invalid_guests");
  });

  it("maps invalid_party to guests field", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: invalid party",
        details: "invalid_party",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.details?.reason, "invalid_party");
  });

  it("maps guests_required to guests field", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: guests required",
        details: "guests_required",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.details?.field, "guests");
    assert.equal(result.details?.reason, "guests_required");
  });

  it("maps over_pet_capacity to pets field and HINT max", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: exceeds site max pets",
        details: "over_pet_capacity",
        hint: "2",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.details?.field, "pets");
    assert.equal(result.details?.reason, "over_pet_capacity");
    assert.equal(result.details?.max, 2);
  });

  it("maps seasonal booking detail codes", () => {
    for (const reason of [
      "season_inactive",
      "season_park_mismatch",
      "site_not_seasonal",
      "missing_rate",
    ] as const) {
      const result = mapCreateBookingRpcError(
        pgError({
          code: "22023",
          message: "create_seasonal_booking",
          details: reason,
        }),
      );
      assert.equal(result.success, false);
      if (result.success) return;
      assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
      assert.equal(result.details?.reason, reason);
    }
  });

  it("maps pets_not_allowed and invalid_pets to the pets field", () => {
    for (const reason of ["pets_not_allowed", "invalid_pets"] as const) {
      const result = mapCreateBookingRpcError(
        pgError({
          code: "22023",
          message: `create_booking: ${reason}`,
          details: reason,
        }),
      );
      assert.equal(result.success, false);
      if (result.success) return;
      assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
      assert.equal(result.details?.field, "pets");
      assert.equal(result.details?.reason, reason);
    }
  });

  it("maps stay DETAIL values, including invalid_dates, to the stay field", () => {
    const cases = [
      ["invalid_check_in", "invalid_check_in"],
      ["invalid_last_night", "invalid_last_night"],
      ["invalid_dates", "range"],
      ["range", "range"],
      ["too_long", "too_long"],
      ["in_past", "in_past"],
      ["below_min_stay", "below_min_stay"],
    ] as const;
    for (const [detail, reason] of cases) {
      const result = mapCreateBookingRpcError(
        pgError({
          code: "22023",
          message: "create_booking: invalid site or dates",
          details: detail,
        }),
      );
      assert.equal(result.success, false);
      if (result.success) return;
      assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
      assert.equal(result.details?.field, "stay");
      assert.equal(result.details?.reason, reason);
      assert.equal(
        JSON.stringify(result).includes("create_booking:"),
        false,
        "mapped stay error must not leak the RPC message",
      );
    }
  });

  it("maps P0002 site/park misses to DB_NOT_FOUND without Postgres text", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "P0002",
        message: "create_booking: site not found or inactive park",
        details: "internal park row",
        hint: "check sites.id",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, DbErrorCode.DB_NOT_FOUND);
    const json = JSON.stringify(result);
    assert.equal(json.includes("site not found"), false);
    assert.equal(json.includes("internal park row"), false);
    assert.equal(json.includes("check sites.id"), false);
  });

  it("maps overlap and blocked dates to DB_DATES_UNAVAILABLE", () => {
    const overlap = mapCreateBookingRpcError(
      pgError({
        code: "23P01",
        message:
          'conflicting key value violates exclusion constraint "bookings_no_overlap"',
        details: "Key (site_id, daterange)=(…, …) conflicts",
      }),
    );
    assert.equal(overlap.success, false);
    if (overlap.success) return;
    assert.equal(overlap.errorCode, DbErrorCode.DB_DATES_UNAVAILABLE);

    const blocked = mapCreateBookingRpcError(
      pgError({
        code: "U0004",
        message: "create_booking: dates blocked (site_dates_blocked)",
        hint: "Choose dates that are not owner-blocked.",
      }),
    );
    assert.equal(blocked.success, false);
    if (blocked.success) return;
    assert.equal(blocked.errorCode, DbErrorCode.DB_DATES_UNAVAILABLE);
  });

  it("maps unauthorized 42501 to DB_PERMISSION_DENIED", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "42501",
        message: "create_booking: caller not allowed",
        details: "role anon",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, DbErrorCode.DB_PERMISSION_DENIED);
    assert.equal(JSON.stringify(result).includes("caller not allowed"), false);
  });

  it("maps same-day turnover U0007 to DB_SAME_DAY_TURNOVER", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "U0007",
        message: "create_booking: same-day turnover is off",
        details: "same_day_turnover",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, DbErrorCode.DB_SAME_DAY_TURNOVER);
    assert.equal(JSON.stringify(result).includes("same-day turnover is off"), false);
  });

  it("maps soft-deleted guest U0001 to DB_ACCOUNT_DELETED", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "U0001",
        message: "create_booking: guest profile soft-deleted",
      }),
    );
    assert.equal(isAccountDeletedResult(result), true);
    assert.equal(result.success, false);
    if (result.success) return;
    assert.equal(result.errorCode, DbErrorCode.DB_ACCOUNT_DELETED);
    assert.equal(JSON.stringify(result).includes("soft-deleted"), false);
  });

  it("does not treat missing_user as a stay-range error", () => {
    const result = mapCreateBookingRpcError(
      pgError({
        code: "22023",
        message: "create_booking: p_user_id required for trusted writers",
        details: "missing_user",
      }),
    );
    assert.equal(result.success, false);
    if (result.success) return;
    assert.notEqual(result.details?.reason, "range");
    assert.equal(result.errorCode, DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  });
});
