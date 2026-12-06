import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CampgroundReview } from "@/entities/campground-review";
import {
  disambiguateEditReviewOptions,
  formatEditReviewOption,
  formatStayLabel,
  hasStayLabelFields,
} from "./review-labels";

const createdAtFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function tEn(key: string, values?: Record<string, string | number>): string {
  if (key === "stayLabel") {
    return `${values?.site} · ${values?.checkIn} – ${values?.lastNight}`;
  }
  if (key === "editReviewOption") {
    return `${values?.stay} · ${values?.rating} stars`;
  }
  if (key === "editReviewOptionFallback") {
    return `${values?.rating} stars · ${values?.date}`;
  }
  return key;
}

function tFr(key: string, values?: Record<string, string | number>): string {
  if (key === "stayLabel") {
    return `${values?.site} · du ${values?.checkIn} au ${values?.lastNight}`;
  }
  if (key === "editReviewOption") {
    return `${values?.stay} · ${values?.rating} étoiles`;
  }
  if (key === "editReviewOptionFallback") {
    return `${values?.rating} étoiles · ${values?.date}`;
  }
  return key;
}

const baseReview = (overrides: Partial<CampgroundReview>): CampgroundReview => ({
  id: "11111111-1111-4111-8111-111111111111",
  campgroundId: "22222222-2222-4222-8222-222222222222",
  rating: 4,
  body: "Nice",
  authorDisplayName: "Alex",
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
  editedAt: null,
  bookingConfirmed: true,
  hiddenAt: null,
  ...overrides,
});

describe("formatStayLabel / formatEditReviewOption (#112)", () => {
  it("puts stay before stars and differs for same rating / same created day", () => {
    const a = baseReview({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      siteName: "Site A",
      checkIn: "2026-07-01",
      checkOut: "2026-07-04",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    const b = baseReview({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      siteName: "Site B",
      checkIn: "2026-08-10",
      checkOut: "2026-08-12",
      createdAt: "2026-12-01T18:00:00.000Z",
    });

    const labelA = formatEditReviewOption(a, "en-CA", createdAtFormatter, tEn);
    const labelB = formatEditReviewOption(b, "en-CA", createdAtFormatter, tEn);

    assert.match(labelA, /^Site A ·/);
    assert.match(labelB, /^Site B ·/);
    assert.notEqual(labelA, labelB);
    assert.match(labelA, /4 stars$/);
  });

  it("uses date fallback when stay fields are missing", () => {
    const review = baseReview({});
    const label = formatEditReviewOption(
      review,
      "en-CA",
      createdAtFormatter,
      tEn,
    );
    assert.equal(
      label,
      `4 stars · ${createdAtFormatter.format(new Date(review.createdAt))}`,
    );
  });

  it("formats fr-CA stay wording", () => {
    const stay = formatStayLabel(
      {
        siteName: "Emplacement X",
        checkIn: "2026-07-01",
        checkOut: "2026-07-04",
      },
      "fr-CA",
      tFr,
      { compact: true, now: new Date("2026-12-05T12:00:00Z") },
    );
    assert.match(stay, /^Emplacement X · du /);
    assert.match(stay, / au /);
  });

  it("compact omits year for stays in now's UTC year", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const stay = {
      siteName: "Site A",
      checkIn: "2026-07-01",
      checkOut: "2026-07-04",
    };
    const compact = formatStayLabel(stay, "en-CA", tEn, { compact: true, now });
    const full = formatStayLabel(stay, "en-CA", tEn, { compact: false, now });
    assert.equal(compact.includes("2026"), false);
    assert.equal(full.includes("2026"), true);
  });

  it("compact keeps year for stays in a previous UTC year", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const stay = formatStayLabel(
      {
        siteName: "Site A",
        checkIn: "2025-07-01",
        checkOut: "2025-07-04",
      },
      "en-CA",
      tEn,
      { compact: true, now },
    );
    assert.match(stay, /2025/);
  });

  it("hasStayLabelFields requires site + dates", () => {
    assert.equal(
      hasStayLabelFields(
        baseReview({
          siteName: "A",
          checkIn: "2026-07-01",
          checkOut: "2026-07-04",
        }),
      ),
      true,
    );
    assert.equal(hasStayLabelFields(baseReview({})), false);
  });
});

describe("disambiguateEditReviewOptions", () => {
  it("appends created date when base labels collide", () => {
    const createdA = "2026-12-01T10:00:00.000Z";
    const createdB = "2026-12-02T10:00:00.000Z";
    const base = "Site 1 · Jul 1 – Jul 3 · 4 stars";
    const out = disambiguateEditReviewOptions(
      [
        { id: "a", label: base, createdAt: createdA },
        { id: "b", label: base, createdAt: createdB },
      ],
      createdAtFormatter,
    );
    assert.notEqual(out[0]!.label, out[1]!.label);
    assert.equal(
      out[0]!.label,
      `${base} · ${createdAtFormatter.format(new Date(createdA))}`,
    );
    assert.equal(
      out[1]!.label,
      `${base} · ${createdAtFormatter.format(new Date(createdB))}`,
    );
  });

  it("appends (n) when labels still collide after created date", () => {
    const created = "2026-12-01T12:00:00.000Z";
    const base = "Site 1 · Jul 1 – Jul 3 · 4 stars";
    const out = disambiguateEditReviewOptions(
      [
        { id: "a", label: base, createdAt: created },
        { id: "b", label: base, createdAt: created },
      ],
      createdAtFormatter,
    );
    const dated = `${base} · ${createdAtFormatter.format(new Date(created))}`;
    assert.equal(out[0]!.label, `${dated} (1)`);
    assert.equal(out[1]!.label, `${dated} (2)`);
  });

  it("leaves unique labels alone", () => {
    const out = disambiguateEditReviewOptions(
      [
        {
          id: "a",
          label: "A",
          createdAt: "2026-12-01T12:00:00.000Z",
        },
        {
          id: "b",
          label: "B",
          createdAt: "2026-12-01T12:00:00.000Z",
        },
      ],
      createdAtFormatter,
    );
    assert.deepEqual(out, [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ]);
  });
});
