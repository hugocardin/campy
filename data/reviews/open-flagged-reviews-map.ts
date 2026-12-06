import type {
  FlaggedReviewGroup,
  OpenReviewFlag,
  ReviewHiddenByRole,
} from "@/entities/flagged-review";
import { isUuid } from "@/lib/is-uuid";

export type FlagJson = {
  id?: unknown;
  reason?: unknown;
  isOwnerFlag?: unknown;
  createdAt?: unknown;
  status?: unknown;
  source?: unknown;
};

export type ListRow = {
  review_id: string;
  campground_id: string;
  campground_name: string;
  rating: number;
  body: string | null;
  author_display_name: string | null;
  review_created_at: string;
  hidden_at: string | null;
  /** owner | elevated | null (public or pre-#103d). Required from list RPC tip. */
  hidden_by_role: string | null;
  flag_count: number;
  has_owner_flag: boolean;
  latest_flag_at: string;
  flags: FlagJson[] | null;
  context_flag_count?: number | null;
  has_more?: boolean;
};

/** Fail-closed: unknown role → null. */
export function toHiddenByRole(
  value: unknown,
): ReviewHiddenByRole | null {
  return value === "owner" || value === "elevated" ? value : null;
}

/** Prefer a finite Number(value); null/undefined/NaN → fallback. */
export function finiteOr(value: unknown, fallback: number): number {
  if (value == null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Fail-closed: unknown status/source drops the flag. */
export function toOpenFlag(raw: FlagJson): OpenReviewFlag | null {
  const id = typeof raw.id === "string" ? raw.id : "";
  const reason = typeof raw.reason === "string" ? raw.reason : "";
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : "";
  if (!isUuid(id) || !reason || !createdAt) {
    return null;
  }

  const status =
    raw.status === "open" || raw.status === "actioned" ? raw.status : null;
  if (!status) {
    return null;
  }

  const source =
    raw.source === "report" || raw.source === "owner_hide_audit"
      ? raw.source
      : null;
  if (!source) {
    return null;
  }

  return {
    id,
    reason,
    isOwnerFlag: raw.isOwnerFlag === true,
    createdAt,
    status,
    source,
  };
}

export function toGroup(row: ListRow): FlaggedReviewGroup | null {
  if (!isUuid(row.review_id) || !isUuid(row.campground_id)) {
    return null;
  }
  const flags = (row.flags ?? [])
    .map(toOpenFlag)
    .filter((f): f is OpenReviewFlag => f !== null);

  const openFlagCount = flags.filter((f) => f.status === "open").length;
  const flagCount = finiteOr(row.flag_count, openFlagCount);
  const contextFlagCount = finiteOr(
    row.context_flag_count,
    flags.filter((f) => f.status === "actioned").length,
  );

  return {
    reviewId: row.review_id,
    campgroundId: row.campground_id,
    campgroundName: row.campground_name ?? "",
    rating: Number(row.rating),
    body: row.body,
    authorDisplayName: row.author_display_name,
    reviewCreatedAt: row.review_created_at,
    hiddenAt: row.hidden_at,
    hiddenByRole: toHiddenByRole(row.hidden_by_role),
    flagCount,
    hasOwnerFlag: row.has_owner_flag === true,
    latestFlagAt: row.latest_flag_at,
    contextFlagCount,
    flags,
  };
}
