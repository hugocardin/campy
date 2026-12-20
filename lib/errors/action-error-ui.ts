import { CommonErrorCode } from "./common";

/** next-intl translator shape we need (`t` + `t.has`). */
export type ErrorTranslator = {
  (
    key: string,
    values?: Record<string, string | number | Date>,
  ): string;
  has: (key: string) => boolean;
};

/**
 * Detail keys that may be interpolated into user-visible ICU messages.
 * Empty on purpose: flat error codes do not interpolate `details`. Named
 * missing-field copy comes from caller-supplied `fieldMessages`, never from
 * forwarding raw namespaced ids like `amenity.code` into `{field}`.
 * Media size/limit copy embeds constants in the catalogue (no ICU args).
 */
const INTERPOLATABLE_DETAIL_KEYS = new Set<string>();

/**
 * Entity-namespaced `field` values emitted by amenity actions.
 * Callers map these to form-local required messages (not raw column names).
 */
export const AmenityMissingField = {
  code: "amenity.code",
  category: "amenity.category",
} as const;

/**
 * Entity-namespaced `field` values emitted by site-type actions.
 * Callers map these to form-local required messages (not raw column names).
 */
export const SiteTypeMissingField = {
  code: "siteType.code",
  labelEn: "siteType.label_en",
  labelFr: "siteType.label_fr",
} as const;

/** Optional per-call hooks for translating ActionResult errors. */
export type TranslateErrorOptions = {
  /**
   * Entity-namespaced field → fully translated missing-field message.
   * Prefer form-local copy (e.g. `amenities.errors.codeRequired`) so French can
   * use correct agreement without interpolating a free-form noun into a sentence.
   * Only keys present here get a named message; unlabeled fields stay generic.
   */
  fieldMessages?: Readonly<Record<string, string>>;
  /**
   * Entity-namespaced field → fully translated too-long message
   * (e.g. `amenities.errors.codeTooLong`).
   */
  fieldTooLongMessages?: Readonly<Record<string, string>>;
};

/** Pull the support correlation id from an ActionResult `details` payload. */
export function getActionErrorId(
  details?: Record<string, unknown>,
): string | undefined {
  const id = details?.errorId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

function hasOwnKey(
  object: object,
  key: PropertyKey,
): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Allowlisted ICU values from ActionResult `details`.
 * Currently forwards nothing — unexpected keys (and raw `field` ids) are
 * dropped so they can never reach a `{field}` catalogue placeholder.
 */
export function safeTranslationValues(
  details?: Record<string, unknown>,
): Record<string, string | number> {
  if (!details) {
    return {};
  }

  const values: Record<string, string | number> = {};
  for (const key of INTERPOLATABLE_DETAIL_KEYS) {
    const value = details[key];
    if (typeof value !== "string" || value.length === 0) {
      continue;
    }
    values[key] = value;
  }
  return values;
}

/**
 * Resolve an entity-namespaced field to a caller-supplied missing-field message.
 * Guards prototype keys (`constructor`, `__proto__`, …) via hasOwnProperty.
 * Returns undefined when unlabeled/internal or the mapped message is empty.
 */
export function resolveFieldMessage(
  field: string,
  fieldMessages?: Readonly<Record<string, string>>,
): string | undefined {
  if (!fieldMessages || !hasOwnKey(fieldMessages, field)) {
    return undefined;
  }
  const message = fieldMessages[field];
  if (typeof message !== "string" || message.trim().length === 0) {
    return undefined;
  }
  return message;
}

function looksLikeMissingMessage(message: string, errorCode: string): boolean {
  return (
    message === errorCode ||
    message === `errors.${errorCode}` ||
    message.endsWith(`.${errorCode}`)
  );
}

/**
 * next-intl leaves unsubstituted ICU args as literal `{name}` when no values
 * are passed. With an empty interpolatable-details allowlist that must never
 * reach users — treat any leftover `{` as a formatting failure.
 */
function containsUnsubstitutedPlaceholder(message: string): boolean {
  return message.includes("{");
}

/**
 * Translate an ActionResult `errorCode` via the errors namespace.
 * Falls back when the code is missing, untranslated, or ICU formatting fails
 * (e.g. malformed catalogue entry → next-intl returns `errors.CODE`, or a
 * leftover `{arg}` placeholder when details are not interpolated).
 *
 * For `COMMON_MISSING_FIELD` / `COMMON_FIELD_TOO_LONG` / `COMMON_INVALID_FIELD`,
 * prefers a caller-supplied per-field message (form-local, entity-namespaced)
 * when present; otherwise the generic catalogue entry. Details are never
 * interpolated into ICU.
 */
export function translateErrorCode(
  errorCode: string | undefined,
  tErrors: ErrorTranslator,
  fallback: string,
  details?: Record<string, unknown>,
  options?: TranslateErrorOptions,
): string {
  if (!errorCode || !tErrors.has(errorCode)) {
    return fallback;
  }

  try {
    if (
      errorCode === CommonErrorCode.COMMON_MISSING_FIELD ||
      errorCode === CommonErrorCode.COMMON_INVALID_FIELD
    ) {
      const rawField = details?.field;
      if (typeof rawField === "string" && rawField.length > 0) {
        const named = resolveFieldMessage(rawField, options?.fieldMessages);
        if (named) {
          return named;
        }
      }
    }

    if (errorCode === CommonErrorCode.COMMON_FIELD_TOO_LONG) {
      const rawField = details?.field;
      if (typeof rawField === "string" && rawField.length > 0) {
        const named = resolveFieldMessage(
          rawField,
          options?.fieldTooLongMessages,
        );
        if (named) {
          return named;
        }
      }
    }

    // Only allowlisted detail keys reach ICU (see INTERPOLATABLE_DETAIL_KEYS).
    const values = safeTranslationValues(details);
    const message =
      Object.keys(values).length > 0
        ? tErrors(errorCode, values)
        : tErrors(errorCode);

    if (
      !message ||
      looksLikeMissingMessage(message, errorCode) ||
      containsUnsubstitutedPlaceholder(message)
    ) {
      return fallback;
    }

    return message;
  } catch {
    return fallback;
  }
}

/**
 * Append a translated "Reference: {errorId}" line when present so users can quote it to support.
 * `formatReference` should already be localized (e.g. `tc("errorReference", { errorId })`).
 */
export function withErrorReference(
  message: string,
  details: Record<string, unknown> | undefined,
  formatReference: (errorId: string) => string,
): string {
  const errorId = getActionErrorId(details);
  if (!errorId) {
    return message;
  }
  return `${message}\n${formatReference(errorId)}`;
}
