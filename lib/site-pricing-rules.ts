/**
 * `sites.pricing_rules` is jsonb default `'{}'::jsonb`.
 * Evaluation (weekend / season / per-person) lives in
 * `lib/site-effective-price.ts` and SQL `site_price_for_night`.
 * Per-person applies when search/book passes `guests` (#24 §2 / A23).
 * Admin save: JSON object safety + recognized-key shape validation (#96).
 */

import { GUEST_MAX_PRICE_CAP } from "@/lib/campground-price";
import { GUEST_COUNT_MAX } from "@/lib/guest-count";
import {
  isRecognizedPricingRuleKey,
  parsePricingRuleMmDd,
  pricingRuleAmountInBounds,
  pricingRuleMmDdInRange,
  pricingRulePositiveFinite,
} from "@/lib/site-effective-price";

/** Max length of the *compact* serialized payload (UTF-16 code units). */
export const PRICING_RULES_MAX_CHARS = 8_192;

/**
 * Admin-save multiplier bounds (evaluation still drops out-of-range outputs
 * against the live base; this keeps obvious typos from saving silently).
 */
export const PRICING_RULES_MULTIPLIER_MIN = 0.01;
export const PRICING_RULES_MULTIPLIER_MAX = 100;

/** Max unknown / warning keys shown in the admin amber banner. */
export const PRICING_RULES_WARNING_KEYS_PREVIEW = 5;

/**
 * Soft cap on raw editor text (anti-DoS). Pretty-printed JSON can be several
 * times larger than compact; the authoritative size is compact re-serialization.
 */
export const PRICING_RULES_RAW_TEXT_MAX_CHARS = PRICING_RULES_MAX_CHARS * 8;

/**
 * Max nesting depth for containers (objects/arrays). Root is depth 0.
 * Scalar leaves do not consume a level.
 */
export const PRICING_RULES_MAX_DEPTH = 32;

/** Empty rules document — matches DB default. */
export const EMPTY_PRICING_RULES: Readonly<Record<string, never>> = {};

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const PARSE_PRICING_RULES_REASONS = [
  "invalid_json",
  "not_object",
  "too_large",
  "forbidden_key",
  "non_finite_number",
  "too_deep",
  "shared_ref",
  "invalid_weekend",
  "invalid_season",
  "invalid_per_person",
  "amount_out_of_bounds",
  "multiplier_out_of_bounds",
] as const;

export type ParsePricingRulesReason = (typeof PARSE_PRICING_RULES_REASONS)[number];

const PARSE_PRICING_RULES_REASON_SET = new Set<string>(PARSE_PRICING_RULES_REASONS);

export function isParsePricingRulesReason(
  value: unknown,
): value is ParsePricingRulesReason {
  return typeof value === "string" && PARSE_PRICING_RULES_REASON_SET.has(value);
}

export type PricingRulesObject = Record<string, unknown>;

export type ParsePricingRulesFailure = {
  ok: false;
  reason: ParsePricingRulesReason;
  /** JSON path for shape/bounds errors (e.g. `weekend`, `seasons[0]`). */
  path?: string;
};

export const PRICING_RULES_WARNING_CODES = [
  "season_shadowed",
  "per_person_shadowed",
  "amount_over_multiplier",
  "season_overlap",
] as const;

export type PricingRulesWarningCode =
  (typeof PRICING_RULES_WARNING_CODES)[number];

/** Structured non-blocking admin warning (localized in the form). */
export type PricingRulesWarning = {
  code: PricingRulesWarningCode;
  path: string;
  other?: string;
};

export type ParsePricingRulesSuccess = {
  ok: true;
  data: PricingRulesObject;
  /** Unknown top-level/inner keys (dotted paths) — raw identifiers. */
  unknownKeys?: string[];
  /** Shadowed / overlap / amount-vs-multiplier notes. */
  warnings?: PricingRulesWarning[];
};

export type ParsePricingRulesResult =
  | ParsePricingRulesSuccess
  | ParsePricingRulesFailure;

/**
 * How a DB / loader value relates to a plain object.
 * - `ok` — plain object (may be empty)
 * - `missing` — column not selected / undefined
 * - `unexpected` — null, array, scalar, or non-plain object
 */
export type InspectPricingRulesResult =
  | { kind: "ok"; data: PricingRulesObject }
  | { kind: "missing" }
  | { kind: "unexpected"; value: unknown };

function isPlainObject(value: unknown): value is PricingRulesObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Inspect a DB / loader value without coercing unexpected shapes to `{}`.
 */
export function inspectPricingRulesValue(
  value: unknown,
): InspectPricingRulesResult {
  if (value === undefined) return { kind: "missing" };
  if (!isPlainObject(value)) return { kind: "unexpected", value };
  return { kind: "ok", data: value };
}

/**
 * Coerce a known-good or absent value to a plain object copy.
 * Unexpected shapes (array/scalar/null) still map to `{}` for list fallbacks;
 * prefer {@link inspectPricingRulesValue} when displaying a loaded site.
 */
export function coercePricingRulesObject(value: unknown): PricingRulesObject {
  const inspected = inspectPricingRulesValue(value);
  if (inspected.kind === "ok") return { ...inspected.data };
  return { ...EMPTY_PRICING_RULES };
}

/** Pretty-print for the admin textarea / detail view; fall back to compact if pretty is huge. */
export function formatPricingRulesForEditor(value: unknown): string {
  const obj = coercePricingRulesObject(value);
  const pretty = JSON.stringify(obj, null, 2);
  if (pretty.length <= PRICING_RULES_RAW_TEXT_MAX_CHARS) {
    return pretty;
  }
  return JSON.stringify(obj);
}

/**
 * Walk a parsed JSON value and reject dangerous keys / non-finite numbers /
 * excessive depth / shared object references (decoder DAG bombs).
 */
export function walkPricingRulesValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): ParsePricingRulesFailure | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { ok: false, reason: "non_finite_number" };
    }
    return null;
  }
  if (
    typeof value === "bigint" ||
    typeof value === "symbol" ||
    typeof value === "function"
  ) {
    return { ok: false, reason: "invalid_json" };
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return null;
  }
  // Depth counts containers (objects/arrays) only — not scalar leaves.
  if (depth > PRICING_RULES_MAX_DEPTH) {
    return { ok: false, reason: "too_deep" };
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return { ok: false, reason: "shared_ref" };
    }
    seen.add(value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = walkPricingRulesValue(item, depth + 1, seen);
      if (nested) return nested;
    }
    return null;
  }
  if (!isPlainObject(value)) {
    return { ok: false, reason: "not_object" };
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return { ok: false, reason: "forbidden_key" };
    }
    const nested = walkPricingRulesValue(value[key], depth + 1, seen);
    if (nested) return nested;
  }
  return null;
}

const WEEKEND_KEYS = new Set(["amount", "multiplier"]);
const SEASON_KEYS = new Set(["start", "end", "amount", "multiplier"]);
const PER_PERSON_KEYS = new Set(["amount", "included"]);

function failAmount(path: string): ParsePricingRulesFailure {
  return { ok: false, reason: "amount_out_of_bounds", path };
}

function failMultiplier(path: string): ParsePricingRulesFailure {
  return { ok: false, reason: "multiplier_out_of_bounds", path };
}

/** Multiplier must land in [PRICING_RULES_MULTIPLIER_MIN, PRICING_RULES_MULTIPLIER_MAX]. */
export function pricingRuleMultiplierInBounds(multiplier: number): boolean {
  return (
    Number.isFinite(multiplier) &&
    multiplier >= PRICING_RULES_MULTIPLIER_MIN &&
    multiplier <= PRICING_RULES_MULTIPLIER_MAX
  );
}

/**
 * Strict `included` for admin save: integer in [0, GUEST_COUNT_MAX].
 * Evaluator stays lenient (invalid → 0); save must not silently overcharge.
 */
export function parsePricingRulesIncludedStrict(
  value: unknown,
): number | null {
  let n: number;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    n = Number(value.trim());
  } else {
    return null;
  }
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < 0 || n > GUEST_COUNT_MAX) return null;
  return n;
}

function collectUnknownInnerKeys(
  raw: Record<string, unknown>,
  path: string,
  allowed: Set<string>,
  unknownKeys: string[],
): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      unknownKeys.push(`${path}.${key}`);
    }
  }
}

function fieldPresent(raw: Record<string, unknown>, key: string): boolean {
  return key in raw && raw[key] !== null;
}

function validateAmountField(
  raw: Record<string, unknown>,
  path: string,
  reason: "invalid_weekend" | "invalid_season" | "invalid_per_person",
): ParsePricingRulesFailure | null {
  if (!fieldPresent(raw, "amount")) return null;
  const amount = pricingRulePositiveFinite(raw.amount);
  if (amount == null) {
    return { ok: false, reason, path: `${path}.amount` };
  }
  if (!pricingRuleAmountInBounds(amount)) {
    return failAmount(`${path}.amount`);
  }
  return null;
}

function validateMultiplierField(
  raw: Record<string, unknown>,
  path: string,
  reason: "invalid_weekend" | "invalid_season",
): ParsePricingRulesFailure | null {
  if (!fieldPresent(raw, "multiplier")) return null;
  const multiplier = pricingRulePositiveFinite(raw.multiplier);
  if (multiplier == null) {
    return { ok: false, reason, path: `${path}.multiplier` };
  }
  if (!pricingRuleMultiplierInBounds(multiplier)) {
    return failMultiplier(`${path}.multiplier`);
  }
  return null;
}

function validateWeekendObject(
  raw: unknown,
  path: string,
  unknownKeys: string[],
  warnings: PricingRulesWarning[],
): ParsePricingRulesFailure | null {
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype
  ) {
    return { ok: false, reason: "invalid_weekend", path };
  }
  const obj = raw as Record<string, unknown>;
  collectUnknownInnerKeys(obj, path, WEEKEND_KEYS, unknownKeys);

  const hasAmount = fieldPresent(obj, "amount");
  const hasMultiplier = fieldPresent(obj, "multiplier");
  if (!hasAmount && !hasMultiplier) {
    return { ok: false, reason: "invalid_weekend", path };
  }

  const amountFail = validateAmountField(obj, path, "invalid_weekend");
  if (amountFail) return amountFail;
  const multiplierFail = validateMultiplierField(obj, path, "invalid_weekend");
  if (multiplierFail) return multiplierFail;

  if (hasAmount && hasMultiplier) {
    warnings.push({ code: "amount_over_multiplier", path });
  }
  return null;
}

function validateSeasonObject(
  raw: unknown,
  path: string,
  unknownKeys: string[],
  warnings: PricingRulesWarning[],
): ParsePricingRulesFailure | null {
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype
  ) {
    return { ok: false, reason: "invalid_season", path };
  }
  const obj = raw as Record<string, unknown>;
  collectUnknownInnerKeys(obj, path, SEASON_KEYS, unknownKeys);

  if (!fieldPresent(obj, "start")) {
    return { ok: false, reason: "invalid_season", path: `${path}.start` };
  }
  if (!fieldPresent(obj, "end")) {
    return { ok: false, reason: "invalid_season", path: `${path}.end` };
  }
  if (parsePricingRuleMmDd(obj.start) == null) {
    return { ok: false, reason: "invalid_season", path: `${path}.start` };
  }
  if (parsePricingRuleMmDd(obj.end) == null) {
    return { ok: false, reason: "invalid_season", path: `${path}.end` };
  }

  const hasAmount = fieldPresent(obj, "amount");
  const hasMultiplier = fieldPresent(obj, "multiplier");
  if (!hasAmount && !hasMultiplier) {
    return { ok: false, reason: "invalid_season", path };
  }

  const amountFail = validateAmountField(obj, path, "invalid_season");
  if (amountFail) return amountFail;
  const multiplierFail = validateMultiplierField(obj, path, "invalid_season");
  if (multiplierFail) return multiplierFail;

  if (hasAmount && hasMultiplier) {
    warnings.push({ code: "amount_over_multiplier", path });
  }
  return null;
}

function validatePerPersonObject(
  raw: unknown,
  path: string,
  unknownKeys: string[],
): ParsePricingRulesFailure | null {
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype
  ) {
    return { ok: false, reason: "invalid_per_person", path };
  }
  const obj = raw as Record<string, unknown>;
  collectUnknownInnerKeys(obj, path, PER_PERSON_KEYS, unknownKeys);

  if (!fieldPresent(obj, "amount")) {
    return { ok: false, reason: "invalid_per_person", path: `${path}.amount` };
  }
  const amountFail = validateAmountField(obj, path, "invalid_per_person");
  if (amountFail) return amountFail;

  if (fieldPresent(obj, "included")) {
    if (parsePricingRulesIncludedStrict(obj.included) == null) {
      return {
        ok: false,
        reason: "invalid_per_person",
        path: `${path}.included`,
      };
    }
  }
  return null;
}

/** Leap-year day counts so Feb 29 is included in overlap probes. */
const LEAP_YEAR_DIMS = [
  31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
] as const;

/**
 * Linear overlap warnings: one pass over seasons × 366 days using the shared
 * evaluator range helper. Evaluation still first-match-wins.
 */
function collectSeasonOverlapWarnings(
  seasonEntries: Array<{ path: string; start: number; end: number }>,
  warnings: PricingRulesWarning[],
): void {
  if (seasonEntries.length < 2) return;
  const firstOwner = new Map<number, string>();
  const reported = new Set<string>();

  for (const season of seasonEntries) {
    for (let month = 1; month <= 12; month += 1) {
      const dim = LEAP_YEAR_DIMS[month - 1]!;
      for (let day = 1; day <= dim; day += 1) {
        const md = month * 100 + day;
        if (!pricingRuleMmDdInRange(md, season.start, season.end)) continue;
        const owner = firstOwner.get(md);
        if (owner == null) {
          firstOwner.set(md, season.path);
          continue;
        }
        if (owner === season.path) continue;
        const key = `${season.path}|${owner}`;
        if (reported.has(key)) continue;
        reported.add(key);
        warnings.push({
          code: "season_overlap",
          path: season.path,
          other: owner,
        });
      }
    }
  }
}

export type PricingRulesShapeWarnings = {
  unknownKeys: string[];
  warnings: PricingRulesWarning[];
};

/**
 * Validate recognized keys field-by-field (stricter than evaluation parsers).
 * Unknown top-level/inner keys and shadowed rules → non-blocking warnings.
 * `null` for a recognized key clears that rule (allowed).
 *
 * App-layer only (platform-admin trust boundary). Direct PostgREST / SQL
 * writes are not checked; a SQL CHECK follow-up is parked if needed.
 */
export function validateRecognizedPricingRulesShape(
  rules: PricingRulesObject,
): ParsePricingRulesFailure | PricingRulesShapeWarnings {
  const unknownKeys: string[] = [];
  const warnings: PricingRulesWarning[] = [];

  for (const key of Object.keys(rules)) {
    if (!isRecognizedPricingRuleKey(key)) {
      unknownKeys.push(key);
    }
  }

  if ("weekend" in rules && rules.weekend !== null) {
    const fail = validateWeekendObject(
      rules.weekend,
      "weekend",
      unknownKeys,
      warnings,
    );
    if (fail) return fail;
  }

  const seasonEntries: Array<{ path: string; start: number; end: number }> =
    [];

  if ("seasons" in rules && rules.seasons !== null) {
    const raw = rules.seasons;
    const list = Array.isArray(raw) ? raw : [raw];
    for (let i = 0; i < list.length; i += 1) {
      const path = Array.isArray(raw) ? `seasons[${i}]` : "seasons";
      const fail = validateSeasonObject(
        list[i],
        path,
        unknownKeys,
        warnings,
      );
      if (fail) return fail;
      if (
        typeof list[i] === "object" &&
        list[i] !== null &&
        !Array.isArray(list[i])
      ) {
        const obj = list[i] as Record<string, unknown>;
        const start = parsePricingRuleMmDd(obj.start);
        const end = parsePricingRuleMmDd(obj.end);
        if (start != null && end != null) {
          seasonEntries.push({ path, start, end });
        }
      }
    }
  }

  if ("season" in rules && rules.season !== null) {
    const fail = validateSeasonObject(
      rules.season,
      "season",
      unknownKeys,
      warnings,
    );
    if (fail) return fail;
    // Evaluation prefers non-null `seasons` (including []) and ignores `season`.
    if ("seasons" in rules && rules.seasons !== null) {
      warnings.push({
        code: "season_shadowed",
        path: "season",
        other: "seasons",
      });
    }
    if (
      typeof rules.season === "object" &&
      rules.season !== null &&
      !Array.isArray(rules.season) &&
      !("seasons" in rules && rules.seasons !== null)
    ) {
      const obj = rules.season as Record<string, unknown>;
      const start = parsePricingRuleMmDd(obj.start);
      const end = parsePricingRuleMmDd(obj.end);
      if (start != null && end != null) {
        seasonEntries.push({ path: "season", start, end });
      }
    }
  }

  collectSeasonOverlapWarnings(seasonEntries, warnings);

  const perPersonKeys = ["perPerson", "per_person", "per-person"] as const;
  let firstPerPerson: string | null = null;
  for (const key of perPersonKeys) {
    if (!(key in rules) || rules[key] === null) continue;
    const fail = validatePerPersonObject(rules[key], key, unknownKeys);
    if (fail) return fail;
    if (firstPerPerson == null) {
      firstPerPerson = key;
    } else {
      warnings.push({
        code: "per_person_shadowed",
        path: key,
        other: firstPerPerson,
      });
    }
  }

  return { unknownKeys, warnings };
}

/**
 * Validate an already-parsed unknown value (server-action trust boundary).
 * Safe against BigInt / cycles / shared refs via walk + try/catch stringify.
 * Also rejects recognized keys with invalid shape or out-of-bounds amounts.
 */
export function validatePricingRulesValue(
  value: unknown,
): ParsePricingRulesResult {
  if (value === undefined) {
    return { ok: false, reason: "invalid_json" };
  }
  if (!isPlainObject(value)) {
    return { ok: false, reason: "not_object" };
  }

  const walked = walkPricingRulesValue(value);
  if (walked) return walked;

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (serialized == null || serialized.length > PRICING_RULES_MAX_CHARS) {
    return { ok: false, reason: "too_large" };
  }

  // Re-parse so Infinity/undefined coercion can't sneak past stringify.
  let reparsed: unknown;
  try {
    reparsed = JSON.parse(serialized) as unknown;
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!isPlainObject(reparsed)) {
    return { ok: false, reason: "not_object" };
  }
  const rewalked = walkPricingRulesValue(reparsed);
  if (rewalked) return rewalked;

  // App-layer shape check only (platform-admin trust boundary). Direct
  // PostgREST/SQL writes are not enforced here — park a SQL CHECK if needed.
  const shape = validateRecognizedPricingRulesShape(reparsed);
  if ("ok" in shape && shape.ok === false) return shape;

  const unknownKeys =
    "unknownKeys" in shape && shape.unknownKeys.length > 0
      ? shape.unknownKeys
      : undefined;
  const warnings =
    "warnings" in shape && shape.warnings.length > 0
      ? shape.warnings
      : undefined;

  return {
    ok: true,
    data: reparsed,
    ...(unknownKeys ? { unknownKeys } : {}),
    ...(warnings ? { warnings } : {}),
  };
}

/**
 * Parse admin textarea input into a jsonb-safe plain object.
 * Blank / whitespace-only → `{}`.
 * Authoritative size is compact re-serialization; raw text only has a soft cap.
 */
export function parsePricingRulesInput(
  raw: string | null | undefined,
): ParsePricingRulesResult {
  const text = raw == null ? "" : String(raw);
  if (text.length > PRICING_RULES_RAW_TEXT_MAX_CHARS) {
    return { ok: false, reason: "too_large" };
  }

  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: true, data: { ...EMPTY_PRICING_RULES } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  return validatePricingRulesValue(parsed);
}

/**
 * Resolve `pricing_rules` for a write at the server-action trust boundary.
 * - `undefined` → omit (caller must not write the column)
 * - object / string → validate
 */
export function resolvePricingRulesForWrite(
  raw: unknown,
):
  | {
      ok: true;
      data: PricingRulesObject;
      unknownKeys?: string[];
      warnings?: PricingRulesWarning[];
    }
  | { ok: true; omit: true }
  | ParsePricingRulesFailure {
  if (raw === undefined) {
    return { ok: true, omit: true };
  }
  if (typeof raw === "string") {
    return parsePricingRulesInput(raw);
  }
  return validatePricingRulesValue(raw);
}

/** True when rules are the empty document (or coerced empty). */
export function isEmptyPricingRules(value: unknown): boolean {
  const inspected = inspectPricingRulesValue(value);
  if (inspected.kind !== "ok") return inspected.kind === "missing";
  return Object.keys(inspected.data).length === 0;
}

/** Map parse failure reason → sites.errors.* message key (minus namespace). */
export function pricingRulesErrorMessageKey(
  reason: ParsePricingRulesReason,
):
  | "pricingRulesInvalidJson"
  | "pricingRulesNotObject"
  | "pricingRulesTooLong"
  | "pricingRulesForbiddenKey"
  | "pricingRulesNonFiniteNumber"
  | "pricingRulesTooDeep"
  | "pricingRulesSharedRef"
  | "pricingRulesInvalidWeekend"
  | "pricingRulesInvalidSeason"
  | "pricingRulesInvalidPerPerson"
  | "pricingRulesAmountOutOfBounds"
  | "pricingRulesMultiplierOutOfBounds" {
  switch (reason) {
    case "too_large":
      return "pricingRulesTooLong";
    case "not_object":
      return "pricingRulesNotObject";
    case "forbidden_key":
      return "pricingRulesForbiddenKey";
    case "non_finite_number":
      return "pricingRulesNonFiniteNumber";
    case "too_deep":
      return "pricingRulesTooDeep";
    case "shared_ref":
      return "pricingRulesSharedRef";
    case "invalid_weekend":
      return "pricingRulesInvalidWeekend";
    case "invalid_season":
      return "pricingRulesInvalidSeason";
    case "invalid_per_person":
      return "pricingRulesInvalidPerPerson";
    case "amount_out_of_bounds":
      return "pricingRulesAmountOutOfBounds";
    case "multiplier_out_of_bounds":
      return "pricingRulesMultiplierOutOfBounds";
    case "invalid_json":
    default:
      return "pricingRulesInvalidJson";
  }
}

/** Default `{path}` when a failure omits it (never show the reason code). */
export function pricingRulesDefaultPath(
  reason: ParsePricingRulesReason,
): string {
  switch (reason) {
    case "invalid_weekend":
      return "weekend";
    case "invalid_season":
      return "season";
    case "invalid_per_person":
      return "perPerson";
    case "amount_out_of_bounds":
    case "multiplier_out_of_bounds":
    default:
      return "pricing_rules";
  }
}

/** Map structured warning code → sites.form.* message key (minus namespace). */
export function pricingRulesWarningMessageKey(
  code: PricingRulesWarningCode,
):
  | "pricingRulesWarnSeasonShadowed"
  | "pricingRulesWarnPerPersonShadowed"
  | "pricingRulesWarnAmountOverMultiplier"
  | "pricingRulesWarnSeasonOverlap" {
  switch (code) {
    case "season_shadowed":
      return "pricingRulesWarnSeasonShadowed";
    case "per_person_shadowed":
      return "pricingRulesWarnPerPersonShadowed";
    case "amount_over_multiplier":
      return "pricingRulesWarnAmountOverMultiplier";
    case "season_overlap":
      return "pricingRulesWarnSeasonOverlap";
  }
}

/** Format unknown/warning keys for the admin banner (first N + remainder). */
export function formatPricingRulesWarningKeys(
  keys: string[],
  preview = PRICING_RULES_WARNING_KEYS_PREVIEW,
): { keys: string; more: number } {
  if (keys.length <= preview) {
    return { keys: keys.join(", "), more: 0 };
  }
  return {
    keys: keys.slice(0, preview).join(", "),
    more: keys.length - preview,
  };
}

/** Re-export cap so admin messages stay in sync with evaluation. */
export { GUEST_MAX_PRICE_CAP as PRICING_RULES_AMOUNT_MAX };
