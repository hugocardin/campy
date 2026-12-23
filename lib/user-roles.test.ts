import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
  USER_ROLE_USER,
} from "@/lib/constants";
import {
  countLivePlatformAdmins,
  isLastLivePlatformAdminDemotion,
  isUserRoleCode,
  mapUserWithRoleRow,
  roleCodeFromJoin,
  userRoleConfirmLabel,
} from "./user-roles";

describe("isUserRoleCode", () => {
  it("accepts the four Campy role codes", () => {
    assert.equal(isUserRoleCode(USER_ROLE_USER), true);
    assert.equal(isUserRoleCode(USER_ROLE_OWNER), true);
    assert.equal(isUserRoleCode(USER_ROLE_ADMIN), true);
    assert.equal(isUserRoleCode(USER_ROLE_PLATEFORMADMIN), true);
  });

  it("rejects unknown or empty values", () => {
    assert.equal(isUserRoleCode("superadmin"), false);
    assert.equal(isUserRoleCode(""), false);
    assert.equal(isUserRoleCode(null), false);
    assert.equal(isUserRoleCode(1), false);
  });
});

describe("roleCodeFromJoin", () => {
  it("reads object and array embeds", () => {
    assert.equal(roleCodeFromJoin({ code: "owner" }), "owner");
    assert.equal(roleCodeFromJoin([{ code: "admin" }]), "admin");
  });

  it("returns null for missing codes", () => {
    assert.equal(roleCodeFromJoin(null), null);
    assert.equal(roleCodeFromJoin({}), null);
    assert.equal(roleCodeFromJoin([]), null);
  });
});

describe("mapUserWithRoleRow", () => {
  it("maps a live profile and skips deleted or unknown roles", () => {
    assert.deepEqual(
      mapUserWithRoleRow({
        id: "11111111-1111-1111-1111-111111111111",
        full_name: "  Ada  ",
        email: " ada@example.com ",
        deleted_at: null,
        user_roles: { code: USER_ROLE_OWNER },
      }),
      {
        id: "11111111-1111-1111-1111-111111111111",
        full_name: "Ada",
        email: "ada@example.com",
        role_name: USER_ROLE_OWNER,
      },
    );
    assert.equal(
      mapUserWithRoleRow({
        id: "11111111-1111-1111-1111-111111111111",
        full_name: "Ada",
        email: "ada@example.com",
        deleted_at: "2026-01-01T00:00:00Z",
        user_roles: { code: USER_ROLE_USER },
      }),
      null,
    );
    assert.equal(
      mapUserWithRoleRow({
        id: "11111111-1111-1111-1111-111111111111",
        full_name: "Ada",
        email: "ada@example.com",
        user_roles: { code: "legacy" },
      }),
      null,
    );
  });
});

describe("countLivePlatformAdmins", () => {
  it("counts only platform_admin rows", () => {
    assert.equal(
      countLivePlatformAdmins([
        {
          id: "a",
          full_name: "A",
          email: "a@example.com",
          role_name: USER_ROLE_PLATEFORMADMIN,
        },
        {
          id: "b",
          full_name: "B",
          email: "b@example.com",
          role_name: USER_ROLE_ADMIN,
        },
        {
          id: "c",
          full_name: "C",
          email: "c@example.com",
          role_name: USER_ROLE_PLATEFORMADMIN,
        },
      ]),
      2,
    );
  });
});

describe("userRoleConfirmLabel", () => {
  it("prefers email, then name, then id", () => {
    assert.equal(
      userRoleConfirmLabel({
        id: "id-1",
        email: "ada@example.com",
        full_name: "Ada",
      }),
      "ada@example.com",
    );
    assert.equal(
      userRoleConfirmLabel({
        id: "id-1",
        email: "  ",
        full_name: "Ada",
      }),
      "Ada",
    );
    assert.equal(
      userRoleConfirmLabel({
        id: "id-1",
        email: "",
        full_name: "",
      }),
      "id-1",
    );
  });
});

describe("isLastLivePlatformAdminDemotion", () => {
  it("blocks demoting the last live platform admin", () => {
    assert.equal(
      isLastLivePlatformAdminDemotion(
        USER_ROLE_PLATEFORMADMIN,
        USER_ROLE_USER,
        1,
      ),
      true,
    );
    assert.equal(
      isLastLivePlatformAdminDemotion(
        USER_ROLE_PLATEFORMADMIN,
        USER_ROLE_USER,
        2,
      ),
      false,
    );
    assert.equal(
      isLastLivePlatformAdminDemotion(
        USER_ROLE_ADMIN,
        USER_ROLE_USER,
        1,
      ),
      false,
    );
    assert.equal(
      isLastLivePlatformAdminDemotion(
        USER_ROLE_PLATEFORMADMIN,
        USER_ROLE_PLATEFORMADMIN,
        1,
      ),
      false,
    );
  });
});
