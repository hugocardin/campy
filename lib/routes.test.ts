import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routes } from "./routes";

describe("routes.campgroundSiteBook", () => {
  const campgroundId = "11111111-1111-4111-8111-111111111111";
  const siteId = "22222222-2222-4222-8222-222222222222";

  it("omits query when stay nights are absent", () => {
    assert.equal(
      routes.campgroundSiteBook(campgroundId, siteId),
      `/campgrounds/${campgroundId}/sites/${siteId}/book`,
    );
  });

  it("puts check-in / last-night on the book URL", () => {
    assert.equal(
      routes.campgroundSiteBook(campgroundId, siteId, {
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
      }),
      `/campgrounds/${campgroundId}/sites/${siteId}/book?checkIn=2026-07-01&lastNight=2026-07-03`,
    );
  });

  it("puts guests on the book URL", () => {
    assert.equal(
      routes.campgroundSiteBook(campgroundId, siteId, {
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        guests: 4,
      }),
      `/campgrounds/${campgroundId}/sites/${siteId}/book?checkIn=2026-07-01&lastNight=2026-07-03&guests=4`,
    );
  });
});

describe("routes.campgroundDetail", () => {
  const campgroundId = "11111111-1111-4111-8111-111111111111";

  it("carries stay nights and guests for book links", () => {
    assert.equal(
      routes.campgroundDetail(campgroundId, {
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        guests: 4,
      }),
      `/campgrounds/${campgroundId}?checkIn=2026-07-01&lastNight=2026-07-03&guests=4`,
    );
  });

  it("carries adults and child ages for book links", () => {
    assert.equal(
      routes.campgroundDetail(campgroundId, {
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        guests: 3,
        adults: 2,
        childAges: [8],
      }),
      `/campgrounds/${campgroundId}?checkIn=2026-07-01&lastNight=2026-07-03&guests=3&adults=2&childAges=8`,
    );
    assert.equal(
      routes.campgroundDetail(campgroundId, {
        guests: 3,
        adults: 0,
        childAges: [8],
      }),
      `/campgrounds/${campgroundId}?guests=3`,
    );
  });

  it("carries pets for book links", () => {
    assert.equal(
      routes.campgroundDetail(campgroundId, {
        guests: 2,
        adults: 2,
        pets: 1,
      }),
      `/campgrounds/${campgroundId}?guests=2&adults=2&pets=1`,
    );
    assert.equal(
      routes.campgroundSiteBook(campgroundId, "22222222-2222-4222-8222-222222222222", {
        guests: 2,
        adults: 2,
        pets: 1,
      }),
      `/campgrounds/${campgroundId}/sites/22222222-2222-4222-8222-222222222222/book?adults=2&guests=2&pets=1`,
    );
  });
});

describe("routes.auth", () => {
  it("builds ?redirect= for post-auth return (defense in depth)", () => {
    const book =
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03";
    assert.equal(routes.auth(), "/auth");
    assert.equal(
      routes.auth({ redirect: book }),
      `/auth?redirect=${encodeURIComponent(book)}`,
    );
  });
});

describe("routes.authForgotPassword", () => {
  it("keeps the sanitized post-auth redirect on the reset request page", () => {
    assert.equal(routes.authForgotPassword(), "/auth/forgot-password");
    assert.equal(
      routes.authForgotPassword({ redirect: "/profile/bookings" }),
      `/auth/forgot-password?redirect=${encodeURIComponent("/profile/bookings")}`,
    );
  });
});

describe("routes.authResetPassword", () => {
  it("is the new-password page after the recovery callback", () => {
    assert.equal(routes.authResetPassword(), "/auth/reset-password");
  });
});

describe("routes.authCallback", () => {
  it("is a stable non-localized path for Supabase emailRedirectTo", () => {
    assert.equal(routes.authCallback(), "/auth/callback");
  });
});

describe("routes.profileBookmarks", () => {
  it("is the guest saved-campgrounds path (B6)", () => {
    assert.equal(routes.profileBookmarks(), "/profile/bookmarks");
  });
});

describe("routes legal pages", () => {
  it("registers Terms, Privacy, and Cancellation Policy for checkout links (#197)", () => {
    assert.equal(routes.terms(), "/terms");
    assert.equal(routes.privacy(), "/privacy");
    assert.equal(routes.cancellationPolicy(), "/cancellation-policy");
  });
});

describe("routes.platformAdmin.flaggedReviews", () => {
  it("is the support admin flagged-reviews queue (L2.4)", () => {
    assert.equal(
      routes.platformAdmin.flaggedReviews(),
      "/platformAdmin/flagged-reviews",
    );
  });
});

describe("routes.platformAdmin.campgroundAvailability", () => {
  it("is the park-level bulk availability calendar (E2)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundAvailability(id),
      `/platformAdmin/campgrounds/${id}/availability`,
    );
  });
});

describe("routes.platformAdmin.campgroundAgeBands", () => {
  it("is the park-ops child age-band configuration page (#162)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundAgeBands(id),
      `/platformAdmin/campgrounds/${id}/age-bands`,
    );
  });
});

describe("routes.platformAdmin.campgroundSeasonal", () => {
  it("is the park-ops seasonal camping page (#193)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundSeasonal(id),
      `/platformAdmin/campgrounds/${id}/seasonal`,
    );
  });
});

describe("routes.platformAdmin.campgroundPetFees", () => {
  it("is the park-ops pet fee configuration page (#199)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundPetFees(id),
      `/platformAdmin/campgrounds/${id}/pet-fees`,
    );
  });
});

describe("routes.platformAdmin.campgroundOccupancy", () => {
  it("is the park occupancy analytics stub (E3)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundOccupancy(id),
      `/platformAdmin/campgrounds/${id}/occupancy`,
    );
  });
});

describe("routes.platformAdmin.campgroundBookings", () => {
  it("is the park-ops bookings and arrivals page (#196)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      routes.platformAdmin.campgroundBookings(id),
      `/platformAdmin/campgrounds/${id}/bookings`,
    );
  });
});

describe("routes messaging (#191)", () => {
  const campgroundId = "11111111-1111-4111-8111-111111111111";
  const threadId = "22222222-2222-4222-8222-222222222222";
  const bookingId = "33333333-3333-4333-8333-333333333333";

  it("builds guest inbox, thread, and compose paths", () => {
    assert.equal(routes.profileMessages(), "/profile/messages");
    assert.equal(
      routes.profileMessageThread(threadId),
      `/profile/messages/${threadId}`,
    );
    assert.equal(
      routes.profileMessageCompose({ campgroundId, bookingId }),
      `/profile/messages/new?campgroundId=${campgroundId}&bookingId=${bookingId}`,
    );
  });

  it("builds park-ops message paths", () => {
    assert.equal(
      routes.platformAdmin.campgroundMessages(campgroundId),
      `/platformAdmin/campgrounds/${campgroundId}/messages`,
    );
    assert.equal(
      routes.platformAdmin.campgroundMessageThread(campgroundId, threadId),
      `/platformAdmin/campgrounds/${campgroundId}/messages/${threadId}`,
    );
  });
});
