import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
  USER_ROLE_USER,
} from "@/lib/constants";
import { canAccessPlatformAdminPath } from "./platform-admin-access";
import { routes } from "./routes";

describe("canAccessPlatformAdminPath", () => {
  const flagged = routes.platformAdmin.flaggedReviews();
  const root = routes.platformAdmin.root();
  const amenities = routes.platformAdmin.amenities();

  it("allows platform_admin on catalog and flagged-reviews", () => {
    assert.equal(
      canAccessPlatformAdminPath(root, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(amenities, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(flagged, USER_ROLE_PLATEFORMADMIN),
      true,
    );
  });

  it("allows admin only on flagged-reviews (not catalog)", () => {
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_ADMIN), true);
    assert.equal(
      canAccessPlatformAdminPath(`${flagged}/extra`, USER_ROLE_ADMIN),
      true,
    );
    assert.equal(canAccessPlatformAdminPath(root, USER_ROLE_ADMIN), false);
    assert.equal(canAccessPlatformAdminPath(amenities, USER_ROLE_ADMIN), false);
  });

  it("rejects guest, owner, and empty", () => {
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_USER), false);
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_OWNER), false);
    assert.equal(canAccessPlatformAdminPath(flagged, null), false);
    assert.equal(canAccessPlatformAdminPath(root, undefined), false);
  });

  it("rejects non-platformAdmin paths", () => {
    assert.equal(
      canAccessPlatformAdminPath(routes.profile(), USER_ROLE_PLATEFORMADMIN),
      false,
    );
  });
});
