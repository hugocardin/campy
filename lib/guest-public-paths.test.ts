import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isPublicGuestPath,
  isPublicLegalPath,
} from "./guest-public-paths";
import { routes } from "./routes";

describe("isPublicLegalPath", () => {
  it("allows the three guest legal pages signed out", () => {
    assert.equal(isPublicLegalPath(routes.terms()), true);
    assert.equal(isPublicLegalPath(routes.privacy()), true);
    assert.equal(isPublicLegalPath(routes.cancellationPolicy()), true);
  });

  it("rejects nested or unknown legal-looking paths", () => {
    assert.equal(isPublicLegalPath("/terms/extra"), false);
    assert.equal(isPublicLegalPath("/privacy-policy"), false);
    assert.equal(isPublicLegalPath("/cancellation"), false);
  });
});

describe("isPublicGuestPath", () => {
  it("keeps home, auth, campground detail, and legal pages public", () => {
    assert.equal(isPublicGuestPath(routes.home()), true);
    assert.equal(isPublicGuestPath(routes.auth()), true);
    assert.equal(
      isPublicGuestPath(
        `${routes.campgrounds()}/11111111-1111-4111-8111-111111111111`,
      ),
      true,
    );
    assert.equal(isPublicGuestPath(routes.terms()), true);
    assert.equal(isPublicGuestPath(routes.privacy()), true);
    assert.equal(isPublicGuestPath(routes.cancellationPolicy()), true);
  });

  it("still requires sign-in for book, profile, and park ops", () => {
    assert.equal(
      isPublicGuestPath(
        `${routes.campgrounds()}/11111111-1111-4111-8111-111111111111/sites/22222222-2222-4222-8222-222222222222/book`,
      ),
      false,
    );
    assert.equal(isPublicGuestPath(routes.profile()), false);
    assert.equal(isPublicGuestPath(routes.profileBookings()), false);
    assert.equal(isPublicGuestPath(routes.assistant()), false);
    assert.equal(isPublicGuestPath(routes.platformAdmin.root()), false);
  });
});
