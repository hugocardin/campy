import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DbErrorCode, resultError, resultSuccess } from "@/lib/errors";
import { isAccountDeletedResult } from "./account-deleted-result";

describe("isAccountDeletedResult", () => {
  it("is true only for DB_ACCOUNT_DELETED failures", () => {
    assert.equal(
      isAccountDeletedResult(resultError(DbErrorCode.DB_ACCOUNT_DELETED)),
      true,
    );
    assert.equal(
      isAccountDeletedResult(resultError(DbErrorCode.DB_DATES_UNAVAILABLE)),
      false,
    );
    assert.equal(isAccountDeletedResult(resultSuccess()), false);
    assert.equal(isAccountDeletedResult(resultError()), false);
  });
});
