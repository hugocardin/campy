import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { showsGuestSiteFooter } from "./guest-site-footer";
import { routes } from "./routes";

describe("showsGuestSiteFooter", () => {
  it("shows the footer on guest pages including legal routes", () => {
    assert.equal(showsGuestSiteFooter(routes.home()), true);
    assert.equal(showsGuestSiteFooter(routes.auth()), true);
    assert.equal(showsGuestSiteFooter(routes.profile()), true);
    assert.equal(showsGuestSiteFooter(routes.terms()), true);
    assert.equal(showsGuestSiteFooter(routes.privacy()), true);
    assert.equal(showsGuestSiteFooter(routes.cancellationPolicy()), true);
  });

  it("hides the footer on park-ops and platform-admin shells", () => {
    assert.equal(showsGuestSiteFooter(routes.platformAdmin.root()), false);
    assert.equal(
      showsGuestSiteFooter(routes.platformAdmin.campgrounds()),
      false,
    );
    assert.equal(
      showsGuestSiteFooter(
        routes.platformAdmin.campgroundBookings(
          "11111111-1111-4111-8111-111111111111",
        ),
      ),
      false,
    );
  });
});
