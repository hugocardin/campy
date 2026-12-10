import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
  USER_ROLE_USER,
} from "@/lib/constants";
import { isParkOpsElevatedRole, isParkOpsRole } from "./park-ops-role";

describe("isParkOpsRole", () => {
  it("allows owner, admin, and platform_admin", () => {
    assert.equal(isParkOpsRole(USER_ROLE_OWNER), true);
    assert.equal(isParkOpsRole(USER_ROLE_ADMIN), true);
    assert.equal(isParkOpsRole(USER_ROLE_PLATEFORMADMIN), true);
  });

  it("rejects guest and empty", () => {
    assert.equal(isParkOpsRole(USER_ROLE_USER), false);
    assert.equal(isParkOpsRole(null), false);
    assert.equal(isParkOpsRole(undefined), false);
  });
});

describe("isParkOpsElevatedRole", () => {
  it("allows support/platform only", () => {
    assert.equal(isParkOpsElevatedRole(USER_ROLE_ADMIN), true);
    assert.equal(isParkOpsElevatedRole(USER_ROLE_PLATEFORMADMIN), true);
    assert.equal(isParkOpsElevatedRole(USER_ROLE_OWNER), false);
    assert.equal(isParkOpsElevatedRole(USER_ROLE_USER), false);
  });
});
