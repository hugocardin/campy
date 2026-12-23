import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatChildAgesParam,
  parseChildAges,
  parseSearchPartyParams,
  partyFromSearchParams,
  partyNeedsPetFriendly,
  partyPeopleCount,
} from "./search-party";

describe("search party", () => {
  it("defaults the display party when no params are set", () => {
    const { party, explicit } = partyFromSearchParams({});
    assert.equal(explicit, false);
    assert.equal(party.adults, 2);
    assert.deepEqual(party.childAges, []);
    assert.equal(party.pets, 0);
  });

  it("reads adults, child ages, and pets", () => {
    const party = parseSearchPartyParams({
      adults: "2",
      childAges: "8,0,17",
      pets: "1",
    });
    assert.deepEqual(party, { adults: 2, childAges: [8, 0, 17], pets: 1 });
    assert.equal(partyPeopleCount(party!), 5);
    assert.equal(partyNeedsPetFriendly(1), true);
    assert.equal(formatChildAgesParam([8, 0]), "8,0");
  });

  it("rejects out-of-range child ages", () => {
    assert.equal(parseChildAges("18"), undefined);
    assert.equal(parseSearchPartyParams({ adults: "0" }), null);
  });

  it("treats empty party params as unset and rejects invalid pets or ages", () => {
    assert.equal(parseSearchPartyParams({}), null);
    assert.deepEqual(parseChildAges(""), []);
    assert.equal(parseChildAges("1,2,3,4,5,6,7,8,9"), undefined);
    assert.equal(parseSearchPartyParams({ pets: "21" }), null);
    assert.equal(parseSearchPartyParams({ pets: "-1" }), null);
    assert.equal(parseSearchPartyParams({ pets: "1.5" }), null);
    assert.deepEqual(parseSearchPartyParams({ pets: "0" }), {
      adults: 2,
      childAges: [],
      pets: 0,
    });
  });

  it("maps a legacy guests count to adults", () => {
    const { party, explicit } = partyFromSearchParams({ guests: "4" });
    assert.equal(explicit, true);
    assert.equal(party.adults, 4);
    assert.deepEqual(party.childAges, []);
  });
});
