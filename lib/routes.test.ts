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

describe("routes.authCallback", () => {
  it("is a stable non-localized path for Supabase emailRedirectTo", () => {
    assert.equal(routes.authCallback(), "/auth/callback");
  });
});
