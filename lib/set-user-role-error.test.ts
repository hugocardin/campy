import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PostgrestError } from "@supabase/supabase-js";
import { CommonErrorCode, DbErrorCode } from "@/lib/errors";
import { mapSetUserRoleError } from "./set-user-role-error";

function postgrestError(
  code: string,
  message: string,
): PostgrestError {
  return {
    name: "PostgrestError",
    code,
    message,
    details: "",
    hint: "",
  } as PostgrestError;
}

describe("mapSetUserRoleError", () => {
  it("maps unknown role_code to COMMON_INVALID_FIELD", () => {
    const result = mapSetUserRoleError(
      postgrestError("22023", "unknown role_code: nope"),
    );
    assert.equal(result.success, false);
    if (!result.success) {
      assert.equal(result.errorCode, CommonErrorCode.COMMON_INVALID_FIELD);
    }
  });

  it("maps missing profile to DB_NOT_FOUND", () => {
    const result = mapSetUserRoleError(
      postgrestError("P0002", "profile not found: …"),
    );
    assert.equal(result.success, false);
    if (!result.success) {
      assert.equal(result.errorCode, DbErrorCode.DB_NOT_FOUND);
    }
  });

  it("maps last platform_admin demotion to DB_LAST_PLATFORM_ADMIN", () => {
    const result = mapSetUserRoleError(
      postgrestError("P0001", "cannot demote the last platform_admin"),
    );
    assert.equal(result.success, false);
    if (!result.success) {
      assert.equal(result.errorCode, DbErrorCode.DB_LAST_PLATFORM_ADMIN);
    }
  });

  it("maps non-admin callers to DB_PERMISSION_DENIED", () => {
    const result = mapSetUserRoleError(
      postgrestError("42501", "platform_admin required"),
    );
    assert.equal(result.success, false);
    if (!result.success) {
      assert.equal(result.errorCode, DbErrorCode.DB_PERMISSION_DENIED);
    }
  });
});
