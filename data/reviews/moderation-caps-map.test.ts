import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CampgroundReview } from "@/entities/campground-review";
import { applyModerationCapsRpcResult } from "./moderation-caps-map";

function review(
  partial: Pick<CampgroundReview, "id"> & Partial<CampgroundReview>,
): CampgroundReview {
  return {
    campgroundId: "c1111111-1111-4111-8111-111111111111",
    rating: 5,
    body: null,
    authorDisplayName: "Ada",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    editedAt: null,
    hiddenAt: null,
    ...partial,
  };
}

describe("applyModerationCapsRpcResult", () => {
  it("sets canHide false and canUnhide from row on hidden reviews", () => {
    const hidden = review({
      id: "r1111111-1111-4111-8111-111111111111",
      hiddenAt: "2026-12-02T00:00:00.000Z",
    });
    const out = applyModerationCapsRpcResult(
      [hidden],
      [
        {
          review_id: hidden.id,
          can_hide: false,
          can_unhide: true,
        },
      ],
    );
    assert.equal(out[0]!.canHide, false);
    assert.equal(out[0]!.canUnhide, true);
  });

  it("treats missing hidden ids as canUnhide false", () => {
    const hidden = review({
      id: "r2222222-2222-4222-8222-222222222222",
      hiddenAt: "2026-12-02T00:00:00.000Z",
    });
    const out = applyModerationCapsRpcResult([hidden], []);
    assert.equal(out[0]!.canHide, false);
    assert.equal(out[0]!.canUnhide, false);
  });

  it("leaves missing visible ids without canHide (undefined)", () => {
    const visible = review({ id: "r3333333-3333-4333-8333-333333333333" });
    const out = applyModerationCapsRpcResult([visible], []);
    assert.equal("canHide" in out[0]!, false);
    assert.equal(out[0]!.canHide, undefined);
    assert.equal(out[0]!.canUnhide, false);
  });

  it("applies can_hide / can_unhide when RPC returns the id", () => {
    const visible = review({ id: "r4444444-4444-4444-8444-444444444444" });
    const hidden = review({
      id: "r5555555-5555-4555-8555-555555555555",
      hiddenAt: "2026-12-02T00:00:00.000Z",
    });
    const out = applyModerationCapsRpcResult(
      [visible, hidden],
      [
        {
          review_id: visible.id,
          can_hide: false,
          can_unhide: false,
        },
        {
          review_id: hidden.id,
          can_hide: false,
          can_unhide: true,
        },
      ],
    );
    assert.equal(out[0]!.canHide, false);
    assert.equal(out[0]!.canUnhide, false);
    assert.equal(out[1]!.canHide, false);
    assert.equal(out[1]!.canUnhide, true);
  });

  it("leaves caps unset on RPC error (null rows)", () => {
    const visible = review({ id: "r6666666-6666-4666-8666-666666666666" });
    const out = applyModerationCapsRpcResult([visible], null);
    assert.equal(out[0]!.canHide, undefined);
    assert.equal(out[0]!.canUnhide, undefined);
  });
});
