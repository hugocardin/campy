import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatListingCampgroundLocation } from "./format-campground-location";

describe("formatListingCampgroundLocation", () => {
  it("localizes Canadian, US, and Mexican locations", () => {
    assert.equal(
      formatListingCampgroundLocation(
        { city: "Squamish", province: "BC", country: "CA" },
        "en",
      ),
      "Squamish, British Columbia, Canada",
    );
    assert.equal(
      formatListingCampgroundLocation(
        { city: "Squamish", province: "BC", country: "CA" },
        "fr",
      ),
      "Squamish, Colombie-Britannique, Canada",
    );
    assert.equal(
      formatListingCampgroundLocation(
        { city: "Ashford", province: "WA", country: "US" },
        "fr",
      ),
      "Ashford, Washington, États-Unis",
    );
    assert.equal(
      formatListingCampgroundLocation(
        { city: "Todos Santos", province: "BCS", country: "MX" },
        "en",
      ),
      "Todos Santos, Baja California Sur, Mexico",
    );
    assert.equal(
      formatListingCampgroundLocation(
        { city: "Squamish", province: "BC", country: "CA" },
        "es",
      ),
      "Squamish, Columbia Británica, Canadá",
    );
  });
});
