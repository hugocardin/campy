import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authRedirectTarget,
  bookStayQueryEquals,
  buildBookStaySearchParams,
  parseBookStayQuery,
} from "./book-query";

describe("parseBookStayQuery", () => {
  it("keeps ISO checkIn / lastNight from a record", () => {
    assert.deepEqual(
      parseBookStayQuery({
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        extra: "drop-me",
      }),
      { checkIn: "2026-07-01", lastNight: "2026-07-03" },
    );
  });

  it("reads URLSearchParams and drops malformed dates", () => {
    const params = new URLSearchParams(
      "checkIn=not-a-date&lastNight=2026-07-04&checkIn=2026-07-01",
    );
    // URLSearchParams.get returns the first value for a key.
    assert.deepEqual(parseBookStayQuery(params), {
      lastNight: "2026-07-04",
    });
  });

  it("accepts the first array value when Next passes string[]", () => {
    assert.deepEqual(
      parseBookStayQuery({
        checkIn: ["2026-08-10", "ignored"],
        lastNight: ["2026-08-12"],
      }),
      { checkIn: "2026-08-10", lastNight: "2026-08-12" },
    );
  });
});

describe("buildBookStaySearchParams", () => {
  it("omits empty and non-ISO values", () => {
    const params = buildBookStaySearchParams({
      checkIn: "2026-07-01",
      lastNight: "nope",
    });
    assert.equal(params.toString(), "checkIn=2026-07-01");
    assert.equal(buildBookStaySearchParams(null).toString(), "");
    assert.equal(buildBookStaySearchParams({}).toString(), "");
  });
});

describe("bookStayQueryEquals", () => {
  it("treats missing and empty as equal", () => {
    assert.equal(bookStayQueryEquals({}, { checkIn: undefined }), true);
    assert.equal(
      bookStayQueryEquals(
        { checkIn: "2026-07-01" },
        { checkIn: "2026-07-01", lastNight: "2026-07-02" },
      ),
      false,
    );
  });
});

describe("authRedirectTarget", () => {
  it("appends search so filters/dates survive auth", () => {
    assert.equal(
      authRedirectTarget("/en-CA/campgrounds/a/sites/b/book", ""),
      "/en-CA/campgrounds/a/sites/b/book",
    );
    assert.equal(
      authRedirectTarget(
        "/en-CA/campgrounds/a/sites/b/book",
        "?checkIn=2026-07-01&lastNight=2026-07-03",
      ),
      "/en-CA/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03",
    );
    assert.equal(
      authRedirectTarget("/en-CA/profile", "tab=bookings"),
      "/en-CA/profile?tab=bookings",
    );
  });
});
