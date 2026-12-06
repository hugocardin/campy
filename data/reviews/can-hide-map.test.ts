import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CampgroundReview } from "@/entities/campground-review";
import { applyCanHideRpcResult } from "./can-hide-map";

function review(
  partial: Pick<CampgroundReview, "id"> &
    Partial<CampgroundReview>,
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

describe("applyCanHideRpcResult", () => {
  it("sets canHide false on hidden rows", () => {
    const hidden = review({
      id: "r1111111-1111-4111-8111-111111111111",
      hiddenAt: "2026-12-02T00:00:00.000Z",
    });
    const out = applyCanHideRpcResult([hidden], []);
    assert.equal(out[0]!.canHide, false);
  });

  it("leaves missing visible ids without canHide (undefined)", () => {
    const visible = review({ id: "r2222222-2222-4222-8222-222222222222" });
    const out = applyCanHideRpcResult([visible], []);
    assert.equal("canHide" in out[0]!, false);
    assert.equal(out[0]!.canHide, undefined);
  });

  it("applies can_hide false/true when RPC returns the id", () => {
    const a = review({ id: "r3333333-3333-4333-8333-333333333333" });
    const b = review({ id: "r4444444-4444-4444-8444-444444444444" });
    const out = applyCanHideRpcResult(
      [a, b],
      [
        { review_id: a.id, can_hide: false },
        { review_id: b.id, can_hide: true },
      ],
    );
    assert.equal(out[0]!.canHide, false);
    assert.equal(out[1]!.canHide, true);
  });

  it("leaves canHide unset on RPC error (null rows)", () => {
    const visible = review({ id: "r5555555-5555-4555-8555-555555555555" });
    const out = applyCanHideRpcResult([visible], null);
    assert.equal(out[0]!.canHide, undefined);
  });
});
