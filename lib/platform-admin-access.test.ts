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
  const users = routes.platformAdmin.users();
  const campgrounds = routes.platformAdmin.campgrounds();
  const create = routes.platformAdmin.campgroundCreate();
  const parkView = routes.platformAdmin.campgroundView(
    "11111111-1111-1111-1111-111111111111",
  );
  const siteAvail = routes.platformAdmin.campgroundSiteAvailability(
    "11111111-1111-1111-1111-111111111111",
    "22222222-2222-2222-2222-222222222222",
  );
  const parkBookings = routes.platformAdmin.campgroundBookings(
    "11111111-1111-1111-1111-111111111111",
  );

  it("allows platform_admin on catalog, campgrounds, and flagged-reviews", () => {
    assert.equal(
      canAccessPlatformAdminPath(root, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(amenities, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(users, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(flagged, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(campgrounds, USER_ROLE_PLATEFORMADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(create, USER_ROLE_PLATEFORMADMIN),
      true,
    );
  });

  it("allows admin on flagged-reviews and campgrounds, not catalog root", () => {
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_ADMIN), true);
    assert.equal(
      canAccessPlatformAdminPath(`${flagged}/extra`, USER_ROLE_ADMIN),
      true,
    );
    assert.equal(
      canAccessPlatformAdminPath(campgrounds, USER_ROLE_ADMIN),
      true,
    );
    assert.equal(canAccessPlatformAdminPath(parkView, USER_ROLE_ADMIN), true);
    assert.equal(canAccessPlatformAdminPath(siteAvail, USER_ROLE_ADMIN), true);
    assert.equal(canAccessPlatformAdminPath(parkBookings, USER_ROLE_ADMIN), true);
    assert.equal(canAccessPlatformAdminPath(create, USER_ROLE_ADMIN), false);
    assert.equal(canAccessPlatformAdminPath(root, USER_ROLE_ADMIN), false);
    assert.equal(canAccessPlatformAdminPath(amenities, USER_ROLE_ADMIN), false);
    assert.equal(canAccessPlatformAdminPath(users, USER_ROLE_ADMIN), false);
  });

  it("allows owner on campgrounds (not create, not flagged, not catalog)", () => {
    assert.equal(
      canAccessPlatformAdminPath(campgrounds, USER_ROLE_OWNER),
      true,
    );
    assert.equal(canAccessPlatformAdminPath(parkView, USER_ROLE_OWNER), true);
    assert.equal(canAccessPlatformAdminPath(siteAvail, USER_ROLE_OWNER), true);
    assert.equal(canAccessPlatformAdminPath(parkBookings, USER_ROLE_OWNER), true);
    assert.equal(canAccessPlatformAdminPath(create, USER_ROLE_OWNER), false);
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_OWNER), false);
    assert.equal(canAccessPlatformAdminPath(root, USER_ROLE_OWNER), false);
    assert.equal(canAccessPlatformAdminPath(amenities, USER_ROLE_OWNER), false);
    assert.equal(canAccessPlatformAdminPath(users, USER_ROLE_OWNER), false);
  });

  it("rejects guest and empty", () => {
    assert.equal(canAccessPlatformAdminPath(flagged, USER_ROLE_USER), false);
    assert.equal(canAccessPlatformAdminPath(campgrounds, USER_ROLE_USER), false);
    assert.equal(canAccessPlatformAdminPath(parkBookings, USER_ROLE_USER), false);
    assert.equal(canAccessPlatformAdminPath(users, USER_ROLE_USER), false);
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
