import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  guestAssistantCapacityCount,
  guestAssistantCurrency,
  guestAssistantNightCount,
  guestAssistantStayConstraint,
} from "./stay-constraints";

const openParty = {
  guests: 2,
  adults: null,
  childAges: null,
  pets: 0,
};

describe("guest assistant stay constraints", () => {
  it("counts inclusive last-night stays as exclusive check-out nights", () => {
    assert.equal(guestAssistantNightCount("2027-07-01", "2027-07-04"), 3);
    assert.equal(guestAssistantNightCount("2027-07-04", "2027-07-01"), null);
  });

  it("counts a guests-only party as adults", () => {
    assert.equal(guestAssistantCapacityCount(openParty, []), 2);
  });

  it("rejects inactive parks, short stays, over-capacity parties, and pets", () => {
    const base = {
      parkActive: true,
      stayType: "nightly" as const,
      checkIn: "2027-07-01",
      checkOut: "2027-07-04",
      minStayNights: 2,
      maxGuests: 4,
      maxPets: 1,
      petFriendly: true,
      party: openParty,
      bands: [],
    };
    assert.equal(guestAssistantStayConstraint(base), null);
    assert.equal(
      guestAssistantStayConstraint({ ...base, parkActive: false }),
      "park_inactive",
    );
    assert.equal(
      guestAssistantStayConstraint({ ...base, minStayNights: 4 }),
      "below_min_stay",
    );
    assert.equal(
      guestAssistantStayConstraint({
        ...base,
        party: { ...openParty, guests: 6 },
      }),
      "over_capacity",
    );
    assert.equal(
      guestAssistantStayConstraint({
        ...base,
        petFriendly: false,
        party: { ...openParty, pets: 1 },
      }),
      "pets_not_allowed",
    );
    assert.equal(
      guestAssistantStayConstraint({
        ...base,
        party: { ...openParty, pets: 2 },
      }),
      "over_pet_capacity",
    );
  });

  it("prefers price currency and falls back to the park currency", () => {
    assert.equal(guestAssistantCurrency("USD", "CAD"), "USD");
    assert.equal(guestAssistantCurrency(null, "MXN"), "MXN");
    assert.equal(guestAssistantCurrency("  ", null), null);
  });
});
