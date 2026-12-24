import {
  AuthResponse,
  AuthTokenResponsePassword,
  PostgrestError,
  PostgrestResponse,
  PostgrestSingleResponse,
} from "@supabase/supabase-js";
import {
  ActionResult,
  DbErrorCode,
  DbErrorCodeType,
  resultError,
  resultSuccess,
} from "../errors";
import { mapAuthError } from "./auth-utils";

type SupabaseAuthResult = AuthTokenResponsePassword | AuthResponse;

/** Client-safe details: correlation id only — never Postgres/Node internals. */
type SafeErrorDetails = { errorId: string };

/** Optional client-safe extras callers may attach (never Postgres internals). */
export type MapPostgrestExtraDetails = {
  reason?: string;
  field?: string;
};

export async function handleAuthResponse(
  authFn: () => Promise<SupabaseAuthResult>,
): Promise<ActionResult<void>> {
  const result = await authFn();

  if (result.error) {
    const authErrorCode = mapAuthError(result.error);
    return resultError(authErrorCode);
  }

  return resultSuccess();
}

export async function handleDbResponse<T>(
  query: PromiseLike<PostgrestResponse<T>>,
): Promise<ActionResult<T[]>> {
  const { data, error } = await query;

  if (error) {
    return mapPostgrestError(error);
  }

  return resultSuccess(data);
}

export async function handleDbSingle<T>(
  query: PromiseLike<PostgrestSingleResponse<T>>,
): Promise<ActionResult<T>> {
  const { data, error } = await query;

  if (error) {
    return mapPostgrestError(error);
  }

  if (data === null) {
    return resultError(DbErrorCode.DB_NOT_FOUND);
  }

  return resultSuccess(data);
}

export async function handleDbMaybeSingle<T>(
  promise: Promise<PostgrestSingleResponse<T | null>>,
): Promise<ActionResult<T | null>> {
  const { data, error } = await promise;

  if (error) {
    return mapPostgrestError(error);
  }

  return resultSuccess(data);
}

export async function handleDbNoData(
  query: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<ActionResult<void>> {
  const { error } = await query;

  if (error) {
    return handleUnexpectedError(error);
  }

  return resultSuccess();
}

export function handleUnexpectedError(err: unknown): ActionResult<never> {
  if (isPostgrestError(err)) {
    return mapPostgrestError(err);
  }

  const errorId = crypto.randomUUID();
  logServerError(errorId, "Unexpected database-related error", err);

  return safeClientError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR, errorId);
}

/**
 * Maps PostgREST errors to domain codes; never returns Postgres internals.
 * Optional `extraDetails` (`reason` / `field` only) are merged for the client;
 * `errorId` is always last so callers cannot overwrite the logged reference.
 * Pass `errorCode` to keep a stable domain code when the Postgres SQLSTATE
 * would map differently (e.g. FK-in-use → `DB_RESOURCE_IN_USE`).
 */
export function mapPostgrestError(
  error: PostgrestError,
  extraDetails?: MapPostgrestExtraDetails,
  options?: { errorCode?: DbErrorCodeType },
): ActionResult<never> {
  const errorId = crypto.randomUUID();
  const errorCode = options?.errorCode ?? postgrestErrorCode(error);

  logServerError(errorId, "PostgREST error", error, {
    mappedCode: errorCode,
    ...extraDetails,
  });

  return resultError(errorCode, { ...extraDetails, errorId });
}

function postgrestErrorCode(error: PostgrestError): DbErrorCodeType {
  switch (error.code) {
    case "23505": // unique_violation
      return DbErrorCode.DB_DUPLICATE_VALUE;

    case "23503": // foreign_key_violation
      return DbErrorCode.DB_INVALID_REFERENCE;

    case "23502": // not_null_violation
      return DbErrorCode.DB_NOT_NULL_VIOLATION;

    case "23514": // check_violation
      return DbErrorCode.DB_CHECK_VIOLATION;

    case "23P01": // exclusion_violation — named constraints only
      if (typeof error.message === "string") {
        if (error.message.includes("bookings_no_overlap")) {
          return DbErrorCode.DB_DATES_UNAVAILABLE;
        }
        if (error.message.includes("site_availability_blocks_no_overlap")) {
          return DbErrorCode.DB_AVAILABILITY_BLOCK_OVERLAP;
        }
        if (error.message.includes("campground_seasons_active_no_overlap")) {
          return DbErrorCode.DB_SEASON_OVERLAP;
        }
      }
      return DbErrorCode.DB_UNHANDLED_DATABASE_ERROR;

    case "U0001": // soft-deleted profile (bookings_require_live_guest)
      return DbErrorCode.DB_ACCOUNT_DELETED;

    case "U0002": // open pending hold cap (bookings_pending_hold_guard)
      return DbErrorCode.DB_TOO_MANY_PENDING_HOLDS;

    case "U0003": // block overlaps live booking
      return DbErrorCode.DB_AVAILABILITY_BLOCK_HAS_BOOKINGS;

    case "U0004": // booking overlaps availability block
      return DbErrorCode.DB_DATES_UNAVAILABLE;

    case "U0007": // same-day turnover is off
      return DbErrorCode.DB_SAME_DAY_TURNOVER;

    case "U0005": // campground review not eligible (L2) / flag refused
      if (typeof error.details === "string") {
        const detail = error.details.trim();
        if (detail === "owner_self_review") {
          return DbErrorCode.DB_REVIEW_OWN_PARK;
        }
        if (detail === "self_flag" || detail === "not_flaggable") {
          return DbErrorCode.DB_REVIEW_FLAG_NOT_ALLOWED;
        }
      }
      return DbErrorCode.DB_REVIEW_NOT_ELIGIBLE;

    case "U0006": // review flag / owner-hide audit rate limited (#103/#119)
      if (
        typeof error.details === "string" &&
        error.details.trim() === "hide_rate_limited"
      ) {
        return DbErrorCode.DB_REVIEW_HIDE_RATE_LIMITED;
      }
      return DbErrorCode.DB_REVIEW_FLAG_RATE_LIMITED;

    case "22023": // invalid_parameter_value — named seasonal details only
      if (typeof error.details === "string") {
        if (error.details.trim() === "renewal_deadline_passed") {
          return DbErrorCode.DB_SEASON_RENEWAL_DEADLINE_PASSED;
        }
      }
      return DbErrorCode.DB_UNHANDLED_DATABASE_ERROR;

    case "42501": // insufficient_privilege
      if (typeof error.details === "string") {
        const detail = error.details.trim();
        if (detail === "cannot_unhide_elevated_hide") {
          return DbErrorCode.DB_REVIEW_CANNOT_UNHIDE_ELEVATED;
        }
        if (detail === "cannot_unhide_others_hide") {
          return DbErrorCode.DB_REVIEW_CANNOT_UNHIDE;
        }
        if (detail === "cannot_hide_elevated_unhide") {
          return DbErrorCode.DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE;
        }
      }
      return DbErrorCode.DB_PERMISSION_DENIED;

    // .single(): 0 rows → not found; multiple rows → integrity / unexpected.
    case "PGRST116":
      return isPostgrestZeroRowDetails(error.details)
        ? DbErrorCode.DB_NOT_FOUND
        : DbErrorCode.DB_UNHANDLED_DATABASE_ERROR;

    case "PGRST301": // JWT expired / invalid (PostgREST specific)
    case "PGRST302": // other JWT issues
      return DbErrorCode.DB_SESSION_EXPIRED;

    default:
      return DbErrorCode.DB_UNHANDLED_DATABASE_ERROR;
  }
}

/** PostgREST PGRST116 details for zero-row `.single()` / `.maybeSingle()` misses. */
function isPostgrestZeroRowDetails(details: string | null | undefined): boolean {
  if (typeof details !== "string") {
    return false;
  }
  // e.g. "The result contains 0 rows" (0-row case only — not "2 rows").
  return /\b0 rows\b/i.test(details);
}

function safeClientError(
  errorCode: DbErrorCodeType,
  errorId: string,
): ActionResult<never> {
  const details: SafeErrorDetails = { errorId };
  return resultError(errorCode, details);
}

function isStringOrNull(value: unknown): value is string | null {
  return typeof value === "string" || value === null;
}

/**
 * True for real PostgREST errors (class instance or plain response body).
 * Requires `details` + `hint` keys (values may be `string | null`) so Node/undici
 * `{ code, message }` errors are not misrouted. Plain JSON bodies from postgrest-js
 * (without `throwOnError()`) are not `instanceof PostgrestError`.
 */
export function isPostgrestError(err: unknown): err is PostgrestError {
  if (typeof err !== "object" || err === null) {
    return false;
  }

  if (err instanceof PostgrestError) {
    return true;
  }

  const e = err as Record<string, unknown>;
  return (
    typeof e.code === "string" &&
    typeof e.message === "string" &&
    "details" in e &&
    "hint" in e &&
    isStringOrNull(e.details) &&
    isStringOrNull(e.hint)
  );
}

/** Allowlisted cause snapshot (1–2 levels): name/code/message only — no URLs/headers. */
function summarizeCause(
  cause: unknown,
  depth = 0,
): Record<string, unknown> | undefined {
  if (depth > 1 || cause == null) {
    return undefined;
  }

  if (cause instanceof Error) {
    const snap: Record<string, unknown> = {
      name: cause.name,
      message: cause.message,
    };
    if (typeof (cause as NodeJS.ErrnoException).code === "string") {
      snap.code = (cause as NodeJS.ErrnoException).code;
    }
    const nested = summarizeCause(cause.cause, depth + 1);
    if (nested) {
      snap.cause = nested;
    }
    return snap;
  }

  if (typeof cause === "object") {
    const c = cause as Record<string, unknown>;
    const snap: Record<string, unknown> = {};
    if (typeof c.name === "string") snap.name = c.name;
    if (typeof c.code === "string") snap.code = c.code;
    if (typeof c.message === "string") snap.message = c.message;
    if (Object.keys(snap).length === 0) {
      return undefined;
    }
    if ("cause" in c) {
      const nested = summarizeCause(c.cause, depth + 1);
      if (nested) {
        snap.cause = nested;
      }
    }
    return snap;
  }

  return undefined;
}

/**
 * Log a redacted, support-correlatable snapshot. Avoid dumping raw objects that may
 * carry fetch URL/header/`cause` chains (e.g. admin service-role paths).
 */
function logServerError(
  errorId: string,
  label: string,
  err: unknown,
  extra?: Record<string, unknown>,
): void {
  const prefix = `[${errorId}] ${label}`;

  if (isPostgrestError(err)) {
    console.error(prefix, {
      ...extra,
      code: err.code,
      message: err.message,
      details: err.details,
      hint: err.hint,
    });
    return;
  }

  if (err instanceof Error) {
    const cause = summarizeCause(err.cause);
    console.error(prefix, {
      ...extra,
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...(typeof (err as NodeJS.ErrnoException).code === "string"
        ? { code: (err as NodeJS.ErrnoException).code }
        : {}),
      ...(cause ? { cause } : {}),
    });
    return;
  }

  // Plain non-PostgREST objects (e.g. { code: 'ECONNREFUSED', message }) — allowlist only.
  if (typeof err === "object" && err !== null) {
    const e = err as Record<string, unknown>;
    const cause = "cause" in e ? summarizeCause(e.cause) : undefined;
    console.error(prefix, {
      ...extra,
      ...(typeof e.name === "string" ? { name: e.name } : {}),
      ...(typeof e.code === "string" ? { code: e.code } : {}),
      ...(typeof e.message === "string" ? { message: e.message } : {}),
      ...(cause ? { cause } : {}),
    });
    return;
  }

  console.error(prefix, {
    ...extra,
    valueType: typeof err,
  });
}
