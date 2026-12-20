import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routes } from "./routes";
import { toSafeInternalHref } from "./safe-internal-href";

describe("toSafeInternalHref", () => {
  it("allows relative app paths and strips locale", () => {
    assert.equal(toSafeInternalHref("/profile"), "/profile");
    assert.equal(toSafeInternalHref("/en/profile"), "/profile");
    assert.equal(
      toSafeInternalHref("/fr/platformAdmin/campgrounds"),
      "/platformAdmin/campgrounds",
    );
    assert.equal(
      toSafeInternalHref("/en/profile?tab=bookings"),
      "/profile?tab=bookings",
    );
    assert.equal(
      toSafeInternalHref(
        "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03",
      ),
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03",
    );
  });

  it("preserves search filter query strings on home", () => {
    assert.equal(
      toSafeInternalHref("/fr/?q=banff&province=BC&radiusKm=50"),
      "/?q=banff&province=BC&radiusKm=50",
    );
  });

  it("rejects open redirects", () => {
    assert.equal(toSafeInternalHref("https://evil.example"), routes.profile());
    assert.equal(toSafeInternalHref("//evil.example"), routes.profile());
    assert.equal(toSafeInternalHref("/\\evil.example"), routes.profile());
    assert.equal(toSafeInternalHref("evil.example"), routes.profile());
    assert.equal(toSafeInternalHref(""), routes.profile());
    assert.equal(toSafeInternalHref(undefined), routes.profile());
    assert.equal(toSafeInternalHref("/en//evil.example"), routes.profile());
    assert.equal(toSafeInternalHref("/fr/\\evil.example"), routes.profile());
    assert.equal(toSafeInternalHref("/\tevil.example"), routes.profile());
  });

  it("rejects auth self-redirects", () => {
    assert.equal(toSafeInternalHref("/auth"), routes.profile());
    assert.equal(toSafeInternalHref("/en/auth"), routes.profile());
    assert.equal(toSafeInternalHref("/fr/auth"), routes.profile());
    assert.equal(toSafeInternalHref("/auth?x=1"), routes.profile());
  });

  it("is idempotent for already-safe locale-free hrefs", () => {
    const book =
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03";
    assert.equal(toSafeInternalHref(toSafeInternalHref(book)), book);
    assert.equal(
      toSafeInternalHref(toSafeInternalHref(`/fr${book}`)),
      book,
    );
  });
});
