import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasStayLabelFields } from "@/lib/review-labels";
import {
  isEditableOwnReview,
  toReview,
  type ReviewRow,
} from "./review-row";

const BASE_ROW: ReviewRow = {
  id: "11111111-1111-4111-8111-111111111111",
  campground_id: "22222222-2222-4222-8222-222222222222",
  rating: 4,
  body: "Nice",
  author_display_name: "Alex",
  created_at: "2026-12-01T12:00:00.000Z",
  updated_at: "2026-12-01T12:00:00.000Z",
  edited_at: null,
};

describe("toReview stay metadata (#112)", () => {
  it("maps site_name / check_in / check_out from own-review RPC", () => {
    const review = toReview({
      ...BASE_ROW,
      booking_confirmed: true,
      hidden_at: null,
      site_name: "Site A",
      check_in: "2026-07-01",
      check_out: "2026-07-04",
    });
    assert.equal(review.siteName, "Site A");
    assert.equal(review.checkIn, "2026-07-01");
    assert.equal(review.checkOut, "2026-07-04");
    assert.equal(hasStayLabelFields(review), true);
  });

  it("omits blank stay fields (public list rows)", () => {
    const review = toReview(BASE_ROW);
    assert.equal(review.siteName, undefined);
    assert.equal(review.checkIn, undefined);
    assert.equal(review.checkOut, undefined);
    assert.equal(hasStayLabelFields(review), false);
  });

  it("treats whitespace-only site_name as missing", () => {
    const review = toReview({
      ...BASE_ROW,
      site_name: "   ",
      check_in: "2026-07-01",
      check_out: "2026-07-04",
    });
    assert.equal(hasStayLabelFields(review), false);
  });

  it("trims site_name", () => {
    const review = toReview({
      ...BASE_ROW,
      site_name: " Site 1 ",
      check_in: "2026-07-01",
      check_out: "2026-07-04",
    });
    assert.equal(review.siteName, "Site 1");
    assert.equal(hasStayLabelFields(review), true);
  });

  it("rejects non YYYY-MM-DD stay dates (avoids RangeError)", () => {
    const review = toReview({
      ...BASE_ROW,
      site_name: "Site A",
      check_in: "2026-07-01T00:00:00Z",
      check_out: "not-a-date",
    });
    assert.equal(review.checkIn, undefined);
    assert.equal(review.checkOut, undefined);
    assert.equal(hasStayLabelFields(review), false);
  });

  it("rejects impossible calendar dates", () => {
    const review = toReview({
      ...BASE_ROW,
      site_name: "Site A",
      check_in: "2026-02-31",
      check_out: "2026-07-04",
    });
    assert.equal(review.checkIn, undefined);
    assert.equal(hasStayLabelFields(review), false);
  });
});

describe("toReview owner reply (#103 L2.5)", () => {
  it("maps owner_reply / owner_replied_at", () => {
    const review = toReview({
      ...BASE_ROW,
      owner_reply: "Thanks for staying!",
      owner_replied_at: "2026-12-05T18:00:00.000Z",
    });
    assert.equal(review.ownerReply, "Thanks for staying!");
    assert.equal(review.ownerRepliedAt, "2026-12-05T18:00:00.000Z");
  });

  it("preserves null owner reply (no reply yet)", () => {
    const review = toReview({
      ...BASE_ROW,
      owner_reply: null,
      owner_replied_at: null,
    });
    assert.equal(review.ownerReply, null);
    assert.equal(review.ownerRepliedAt, null);
  });
});

describe("isEditableOwnReview", () => {
  it("requires confirmed booking and non-hidden", () => {
    assert.equal(
      isEditableOwnReview(
        toReview({
          ...BASE_ROW,
          booking_confirmed: true,
          hidden_at: null,
        }),
      ),
      true,
    );
    assert.equal(
      isEditableOwnReview(
        toReview({
          ...BASE_ROW,
          booking_confirmed: false,
          hidden_at: null,
        }),
      ),
      false,
    );
    assert.equal(
      isEditableOwnReview(
        toReview({
          ...BASE_ROW,
          booking_confirmed: true,
          hidden_at: "2026-12-02T00:00:00.000Z",
        }),
      ),
      false,
    );
  });
});
