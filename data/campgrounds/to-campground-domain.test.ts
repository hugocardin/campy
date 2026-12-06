import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parkMediaPublicUrl } from "@/lib/park-media";
import { toCampgroundDomain } from "./to-campground-domain";

const PROJECT = "https://exampleproj.supabase.co"; // pragma: allowlist secret

const baseRow = {
  id: "cg-1",
  name: "Test Park",
  description: null,
  address: null,
  city: "Vancouver",
  province: "BC",
  country: "CA",
  currency: "CAD",
  latitude: 49.28,
  longitude: -123.12,
  website: null,
  phone: null,
  cover_photo: null as string | null,
};

describe("toCampgroundDomain cover_photo", () => {
  const prev = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    if (prev === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prev;
    }
  });

  it("maps park-media cover URL", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROJECT;
    const url = parkMediaPublicUrl("cg-1/cover/obj.jpg", PROJECT);
    const cg = toCampgroundDomain({ ...baseRow, cover_photo: url });
    assert.equal(cg.coverPhoto, url);
  });

  it("null cover stays null", () => {
    const cg = toCampgroundDomain({ ...baseRow, cover_photo: null });
    assert.equal(cg.coverPhoto, null);
  });

  it("non-park-media URL is rejected", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROJECT;
    const cg = toCampgroundDomain({
      ...baseRow,
      cover_photo: "https://evil.example/x.jpg",
    });
    assert.equal(cg.coverPhoto, null);
  });
});

describe("toCampgroundDomain review stats", () => {
  it("maps average_rating and review_count", () => {
    const cg = toCampgroundDomain({
      ...baseRow,
      average_rating: "4.50",
      review_count: 3,
    });
    assert.equal(cg.averageRating, 4.5);
    assert.equal(cg.reviewCount, 3);
  });

  it("uses null average and 0 count when RPC columns are null", () => {
    const cg = toCampgroundDomain({
      ...baseRow,
      average_rating: null,
      review_count: null,
    });
    assert.equal(cg.averageRating, null);
    assert.equal(cg.reviewCount, 0);
  });

  it("defaults when columns are omitted (e.g. v_campgrounds)", () => {
    const cg = toCampgroundDomain(baseRow);
    assert.equal(cg.averageRating, null);
    assert.equal(cg.reviewCount, 0);
  });

  it("maps non-finite average / count to null / 0", () => {
    const cg = toCampgroundDomain({
      ...baseRow,
      average_rating: "abc",
      review_count: Number.NaN,
    });
    assert.equal(cg.averageRating, null);
    assert.equal(cg.reviewCount, 0);
  });

  it("clamps negative review_count to 0", () => {
    const cg = toCampgroundDomain({
      ...baseRow,
      average_rating: 4,
      review_count: -1,
    });
    assert.equal(cg.averageRating, 4);
    assert.equal(cg.reviewCount, 0);
  });
});
