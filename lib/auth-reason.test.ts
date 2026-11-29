import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";
import { parseAuthReason } from "./auth-reason";

describe("parseAuthReason", () => {
  it("accepts the account-deleted allow-list key only", () => {
    assert.equal(parseAuthReason("account-deleted"), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(parseAuthReason("ACCOUNT-DELETED"), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(parseAuthReason(["account-deleted"]), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(parseAuthReason("hacked"), undefined);
    assert.equal(parseAuthReason(undefined), undefined);
  });
});
