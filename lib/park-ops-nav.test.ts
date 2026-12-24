import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parkOpsActiveTab } from "./park-ops-nav";

const id = "11111111-1111-4111-8111-111111111111";
const base = `/platformAdmin/campgrounds/${id}`;

describe("parkOpsActiveTab", () => {
  it("selects overview on the park root and a trailing slash", () => {
    assert.equal(parkOpsActiveTab(base, id), "overview");
    assert.equal(parkOpsActiveTab(`${base}/`, id), "overview");
  });

  it("selects sites for the list and nested site pages", () => {
    assert.equal(parkOpsActiveTab(`${base}/sites`, id), "sites");
    assert.equal(parkOpsActiveTab(`${base}/sites/create`, id), "sites");
    assert.equal(
      parkOpsActiveTab(`${base}/sites/22222222-2222-4222-8222-222222222222`, id),
      "sites",
    );
    assert.equal(
      parkOpsActiveTab(
        `${base}/sites/22222222-2222-4222-8222-222222222222/availability`,
        id,
      ),
      "sites",
    );
  });

  it("selects park-level availability, occupancy, bookings, messages, amenities, age bands, pet fees, and edit", () => {
    assert.equal(parkOpsActiveTab(`${base}/availability`, id), "availability");
    assert.equal(parkOpsActiveTab(`${base}/occupancy`, id), "occupancy");
    assert.equal(parkOpsActiveTab(`${base}/bookings`, id), "bookings");
    assert.equal(parkOpsActiveTab(`${base}/messages`, id), "messages");
    assert.equal(
      parkOpsActiveTab(
        `${base}/messages/22222222-2222-4222-8222-222222222222`,
        id,
      ),
      "messages",
    );
    assert.equal(parkOpsActiveTab(`${base}/amenities`, id), "amenities");
    assert.equal(parkOpsActiveTab(`${base}/age-bands`, id), "ageBands");
    assert.equal(parkOpsActiveTab(`${base}/pet-fees`, id), "petFees");
    assert.equal(parkOpsActiveTab(`${base}/assistant`, id), "assistant");
    assert.equal(parkOpsActiveTab(`${base}/seasonal`, id), "seasonal");
    assert.equal(parkOpsActiveTab(`${base}/edit`, id), "edit");
  });

  it("selects no tab on unmapped park subroutes", () => {
    assert.equal(parkOpsActiveTab(`${base}/unknown-config`, id), null);
  });

  it("returns null outside this campground", () => {
    assert.equal(parkOpsActiveTab("/platformAdmin/campgrounds", id), null);
    assert.equal(
      parkOpsActiveTab(
        "/platformAdmin/campgrounds/33333333-3333-4333-8333-333333333333",
        id,
      ),
      null,
    );
  });
});
