import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
  USER_ROLE_USER,
} from "@/lib/constants";
import { isSupportAdminRole } from "./support-admin-role";

describe("isSupportAdminRole", () => {
  it("allows admin and platform_admin", () => {
    assert.equal(isSupportAdminRole(USER_ROLE_ADMIN), true);
    assert.equal(isSupportAdminRole(USER_ROLE_PLATEFORMADMIN), true);
  });

  it("rejects guest, owner, and empty", () => {
    assert.equal(isSupportAdminRole(USER_ROLE_USER), false);
    assert.equal(isSupportAdminRole(USER_ROLE_OWNER), false);
    assert.equal(isSupportAdminRole(null), false);
    assert.equal(isSupportAdminRole(undefined), false);
    assert.equal(isSupportAdminRole(""), false);
  });
});
