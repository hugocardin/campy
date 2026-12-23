import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  CAMPGROUND_COVER_PLACEHOLDER,
  parkMediaPublicUrl,
} from "@/lib/park-media";
import {
  campgroundHeroPhotoUrls,
  isMissingCampgroundPhotosColumn,
} from "./campground-hero-photos";

const PROJECT = "https://exampleproj.supabase.co"; // pragma: allowlist secret
const PARK = "79ba366c-0980-4b89-843b-96eb6150742b";

describe("campgroundHeroPhotoUrls", () => {
  const prev = process.env.NEXT_PUBLIC_SUPABASE_URL;

  afterEach(() => {
    if (prev === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prev;
    }
  });

  it("puts the cover first and appends gallery photos", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROJECT;
    const cover = parkMediaPublicUrl(`${PARK}/cover/a.jpg`, PROJECT);
    const galleryA = parkMediaPublicUrl(`${PARK}/gallery/b.jpg`, PROJECT);
    const galleryB = parkMediaPublicUrl(`${PARK}/gallery/c.jpg`, PROJECT);
    const result = campgroundHeroPhotoUrls(cover, [galleryA, galleryB], PROJECT);
    assert.deepEqual(result.urls, [cover, galleryA, galleryB]);
    assert.equal(result.usedPlaceholder, false);
  });

  it("keeps a cover-only park as a single hero image", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROJECT;
    const cover = parkMediaPublicUrl(`${PARK}/cover/a.jpg`, PROJECT);
    const result = campgroundHeroPhotoUrls(cover, [], PROJECT);
    assert.deepEqual(result.urls, [cover]);
    assert.equal(result.usedPlaceholder, false);
  });

  it("falls back to the placeholder when the park has no photos", () => {
    const result = campgroundHeroPhotoUrls(null, [], PROJECT);
    assert.deepEqual(result.urls, [CAMPGROUND_COVER_PLACEHOLDER]);
    assert.equal(result.usedPlaceholder, true);
  });

  it("drops foreign URLs and duplicate cover entries", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROJECT;
    const cover = parkMediaPublicUrl(`${PARK}/cover/a.jpg`, PROJECT);
    const gallery = parkMediaPublicUrl(`${PARK}/gallery/b.jpg`, PROJECT);
    const result = campgroundHeroPhotoUrls(
      cover,
      [cover, "https://evil.example/x.jpg", gallery],
      PROJECT,
    );
    assert.deepEqual(result.urls, [cover, gallery]);
  });
});

describe("isMissingCampgroundPhotosColumn", () => {
  it("detects Postgres and PostgREST missing-column errors", () => {
    assert.equal(
      isMissingCampgroundPhotosColumn({
        code: "42703",
        message: "column campgrounds.photos does not exist",
      }),
      true,
    );
    assert.equal(
      isMissingCampgroundPhotosColumn({
        code: "PGRST204",
        message:
          "Could not find the 'photos' column of 'campgrounds' in the schema cache",
      }),
      true,
    );
  });

  it("ignores unrelated errors", () => {
    assert.equal(
      isMissingCampgroundPhotosColumn({
        code: "42501",
        message: "permission denied for table campgrounds",
      }),
      false,
    );
    assert.equal(isMissingCampgroundPhotosColumn(null), false);
  });
});
