import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CommonErrorCode } from "@/lib/errors";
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
});
