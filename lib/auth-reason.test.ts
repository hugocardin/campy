import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";
import {
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
  AUTH_REASON_OAUTH_FAILED,
  AUTH_REASON_RESET_LINK_EXPIRED,
  parseAuthReason,
} from "./auth-reason";

describe("parseAuthReason", () => {
  it("accepts only allow-listed keys", () => {
    assert.equal(parseAuthReason("account-deleted"), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(parseAuthReason("ACCOUNT-DELETED"), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(parseAuthReason(["account-deleted"]), AUTH_REASON_ACCOUNT_DELETED);
    assert.equal(
      parseAuthReason("email-confirm-failed"),
      AUTH_REASON_EMAIL_CONFIRM_FAILED,
    );
    assert.equal(
      parseAuthReason("email-link-expired"),
      AUTH_REASON_EMAIL_LINK_EXPIRED,
    );
    assert.equal(parseAuthReason("oauth-failed"), AUTH_REASON_OAUTH_FAILED);
    assert.equal(
      parseAuthReason("reset-link-expired"),
      AUTH_REASON_RESET_LINK_EXPIRED,
    );
    assert.equal(parseAuthReason("hacked"), undefined);
    assert.equal(parseAuthReason(undefined), undefined);
  });
});
