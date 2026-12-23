import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookStayQueryEquals,
  buildBookStaySearchParams,
  parseBookStayQuery,
} from "./book-query";

describe("parseBookStayQuery", () => {
  it("keeps ISO checkIn / lastNight / guests from a record", () => {
    assert.deepEqual(
      parseBookStayQuery({
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        guests: "4",
        extra: "drop-me",
      }),
      {
        checkIn: "2026-07-01",
        lastNight: "2026-07-03",
        guests: 4,
        adults: 4,
        childAges: [],
      },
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

  it("drops invalid party, pets, and date query params", () => {
    assert.deepEqual(
      parseBookStayQuery({
        checkIn: "2026-13-40",
        lastNight: "yesterday",
        guests: "0",
        adults: "0",
        childAges: "nope",
        pets: "-1",
      }),
      {},
    );
    assert.deepEqual(parseBookStayQuery({ guests: "21" }), {});
    assert.deepEqual(parseBookStayQuery({ guests: "abc" }), {});
    assert.deepEqual(parseBookStayQuery({ adults: "21", childAges: "8" }), {});
    assert.deepEqual(parseBookStayQuery({ pets: "21" }), {});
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

  it("emits guests when valid", () => {
    const params = buildBookStaySearchParams({
      checkIn: "2026-07-01",
      lastNight: "2026-07-03",
      guests: 3,
    });
    assert.equal(params.get("guests"), "3");
    assert.equal(
      buildBookStaySearchParams({ guests: 0 }).toString(),
      "",
    );
  });

  it("carries adults and child ages, and maps legacy guests to adults", () => {
    assert.deepEqual(
      parseBookStayQuery({
        adults: "2",
        childAges: "0,8",
        guests: "4",
      }),
      { adults: 2, childAges: [0, 8], guests: 4 },
    );
    assert.deepEqual(parseBookStayQuery({ guests: "3" }), {
      adults: 3,
      childAges: [],
      guests: 3,
    });
    const params = buildBookStaySearchParams({
      adults: 2,
      childAges: [0, 8],
      guests: 4,
    });
    assert.equal(params.get("adults"), "2");
    assert.equal(params.get("childAges"), "0,8");
    assert.equal(params.get("guests"), "4");
    const invalid = buildBookStaySearchParams({
      adults: 0,
      childAges: [8],
      guests: 3,
    });
    assert.equal(invalid.get("adults"), null);
    assert.equal(invalid.get("childAges"), null);
    assert.equal(invalid.get("guests"), "3");
  });

  it("carries pets separately from guests and child ages", () => {
    assert.deepEqual(
      parseBookStayQuery({
        adults: "2",
        childAges: "8",
        guests: "3",
        pets: "2",
      }),
      { adults: 2, childAges: [8], guests: 3, pets: 2 },
    );
    assert.deepEqual(parseBookStayQuery({ pets: "1" }), { pets: 1 });
    assert.deepEqual(parseBookStayQuery({ pets: "0" }), {});
    assert.deepEqual(parseBookStayQuery({ pets: "21" }), {});
    const params = buildBookStaySearchParams({
      adults: 2,
      guests: 2,
      pets: 1,
    });
    assert.equal(params.get("pets"), "1");
    assert.equal(params.get("guests"), "2");
    assert.equal(
      bookStayQueryEquals({ pets: 1 }, { pets: 1 }),
      true,
    );
    assert.equal(
      bookStayQueryEquals({ pets: 1 }, {}),
      false,
    );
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
    assert.equal(
      bookStayQueryEquals({ guests: 2 }, { guests: 2 }),
      true,
    );
    assert.equal(
      bookStayQueryEquals({ guests: 2 }, { guests: 3 }),
      false,
    );
  });
});
