import type { CampgroundReview } from "@/entities/campground-review";
import { canadianIntlLocale } from "@/lib/format-locale";

export type ReviewLabelT = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export type StayLabelFields = {
  siteName: string;
  checkIn: string;
  checkOut: string;
};

/** Stay fields present for edit-select labeling (#112). */
export function hasStayLabelFields(
  review: CampgroundReview,
): review is CampgroundReview & StayLabelFields {
  return (
    typeof review.siteName === "string" &&
    review.siteName.length > 0 &&
    typeof review.checkIn === "string" &&
    review.checkIn.length > 0 &&
    typeof review.checkOut === "string" &&
    review.checkOut.length > 0
  );
}

export type StayLabelOptions = {
  /** Omit year when both nights fall in `now`'s UTC year. */
  compact?: boolean;
  /** Reference instant for compact year omission (defaults to wall clock). */
  now?: Date;
};

/**
 * Shared stay label for create-select and edit-select (#112).
 * `compact`: omit year when both nights fall in `now`'s UTC year
 * (helps narrow French edit options).
 */
export function formatStayLabel(
  stay: StayLabelFields,
  locale: string,
  t: ReviewLabelT,
  options?: StayLabelOptions,
): string {
  const checkIn = new Date(`${stay.checkIn}T00:00:00Z`);
  const lastNight = new Date(`${stay.checkOut}T00:00:00Z`);
  lastNight.setUTCDate(lastNight.getUTCDate() - 1);

  const referenceYear = (options?.now ?? new Date()).getUTCFullYear();
  const omitYear =
    options?.compact === true &&
    checkIn.getUTCFullYear() === referenceYear &&
    lastNight.getUTCFullYear() === referenceYear;

  const fmt = new Intl.DateTimeFormat(canadianIntlLocale(locale), {
    ...(omitYear ? {} : { year: "numeric" as const }),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return t("stayLabel", {
    site: stay.siteName,
    checkIn: fmt.format(checkIn),
    lastNight: fmt.format(lastNight),
  });
}

/** Base edit-option label (before collision disambiguation). */
export function formatEditReviewOption(
  review: CampgroundReview,
  locale: string,
  createdAtFormatter: Intl.DateTimeFormat,
  t: ReviewLabelT,
  options?: { now?: Date },
): string {
  if (hasStayLabelFields(review)) {
    return t("editReviewOption", {
      rating: review.rating,
      stay: formatStayLabel(review, locale, t, {
        compact: true,
        now: options?.now,
      }),
    });
  }
  return t("editReviewOptionFallback", {
    rating: review.rating,
    date: createdAtFormatter.format(new Date(review.createdAt)),
  });
}

export type EditReviewOptionItem = {
  id: string;
  label: string;
  createdAt: string;
};

/**
 * Last-resort disambiguation when stay labels still collide (#112):
 * append created date; if still tied, append (1), (2), …
 * Preserves input order.
 */
export function disambiguateEditReviewOptions(
  items: EditReviewOptionItem[],
  createdAtFormatter: Intl.DateTimeFormat,
): { id: string; label: string }[] {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const label = items[i]!.label;
    const idxs = groups.get(label);
    if (idxs) idxs.push(i);
    else groups.set(label, [i]);
  }

  const labels = items.map((item) => item.label);

  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    for (const i of idxs) {
      const item = items[i]!;
      labels[i] =
        `${item.label} · ${createdAtFormatter.format(new Date(item.createdAt))}`;
    }
  }

  const afterDate = new Map<string, number[]>();
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const idxs = afterDate.get(label);
    if (idxs) idxs.push(i);
    else afterDate.set(label, [i]);
  }

  for (const idxs of afterDate.values()) {
    if (idxs.length < 2) continue;
    let n = 0;
    for (const i of idxs) {
      n += 1;
      labels[i] = `${labels[i]} (${n})`;
    }
  }

  return items.map((item, i) => ({ id: item.id, label: labels[i]! }));
}
