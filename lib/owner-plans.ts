/**
 * Owner plans and pay-at-park amounts (#231).
 * SQL `campy_plan_commission` is authoritative; this mirrors it for UI estimates.
 */

export const OWNER_PLAN_CODES = ["starter", "standard", "pro"] as const;
export type OwnerPlanCode = (typeof OWNER_PLAN_CODES)[number];

export const PARK_PAYMENT_MODES = ["online", "pay_at_park", "both"] as const;
export type ParkPaymentMode = (typeof PARK_PAYMENT_MODES)[number];

export const BOOKING_PAYMENT_MODES = ["online", "pay_at_park"] as const;
export type BookingPaymentMode = (typeof BOOKING_PAYMENT_MODES)[number];

export const PLAN_FEE_CURRENCIES = ["CAD", "USD", "MXN"] as const;
export type PlanFeeCurrency = (typeof PLAN_FEE_CURRENCIES)[number];

const PLAN_SET = new Set<string>(OWNER_PLAN_CODES);
const PARK_MODE_SET = new Set<string>(PARK_PAYMENT_MODES);
const BOOKING_MODE_SET = new Set<string>(BOOKING_PAYMENT_MODES);
const CURRENCY_SET = new Set<string>(PLAN_FEE_CURRENCIES);

export function isOwnerPlanCode(value: unknown): value is OwnerPlanCode {
  return typeof value === "string" && PLAN_SET.has(value);
}

export function parseOwnerPlanCode(value: unknown): OwnerPlanCode {
  return isOwnerPlanCode(value) ? value : "starter";
}

export function isParkPaymentMode(value: unknown): value is ParkPaymentMode {
  return typeof value === "string" && PARK_MODE_SET.has(value);
}

export function parseParkPaymentMode(value: unknown): ParkPaymentMode {
  return isParkPaymentMode(value) ? value : "online";
}

export function isBookingPaymentMode(
  value: unknown,
): value is BookingPaymentMode {
  return typeof value === "string" && BOOKING_MODE_SET.has(value);
}

export function parsePlanFeeCurrency(value: unknown): PlanFeeCurrency | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CURRENCY_SET.has(code) ? (code as PlanFeeCurrency) : null;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/** max(rate × stay total, minimum fee), capped at the stay. Pro (0%) is 0. */
export function planCommissionAmount(input: {
  stayTotal: number;
  commissionPercent: number;
  minimumFee: number;
}): number {
  const total = Number(input.stayTotal);
  const percent = Number(input.commissionPercent);
  const minimum = Number(input.minimumFee);
  if (!Number.isFinite(total) || total < 0) return 0;
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  let commission = roundMoney((total * percent) / 100);
  if (Number.isFinite(minimum) && commission < minimum) {
    commission = roundMoney(minimum);
  }
  if (commission > total) commission = roundMoney(total);
  return commission;
}

export function resolveBookingPaymentMode(
  parkMode: ParkPaymentMode,
  requested: string | null | undefined,
): BookingPaymentMode | null {
  if (parkMode === "online") return "online";
  if (parkMode === "pay_at_park") return "pay_at_park";
  if (requested === "online" || requested === "pay_at_park") return requested;
  return null;
}

export function bookingPaymentAmounts(input: {
  stayTotal: number;
  commissionPercent: number;
  minimumFee: number;
  paymentMode: BookingPaymentMode;
}): {
  commissionAmount: number;
  depositAmount: number;
  amountDueAtPark: number;
  amountDueNow: number;
} {
  const commissionAmount = planCommissionAmount(input);
  if (input.paymentMode === "pay_at_park") {
    const depositAmount = commissionAmount;
    const amountDueAtPark = roundMoney(
      Math.max(Number(input.stayTotal) - depositAmount, 0),
    );
    return {
      commissionAmount,
      depositAmount,
      amountDueAtPark,
      amountDueNow: depositAmount,
    };
  }
  return {
    commissionAmount,
    depositAmount: 0,
    amountDueAtPark: 0,
    amountDueNow: roundMoney(Number(input.stayTotal) || 0),
  };
}

export type CampgroundBookingTerms = {
  paymentMode: ParkPaymentMode;
  planCode: OwnerPlanCode;
  currency: string;
  commissionPercent: number;
  minimumFee: number;
  country: string;
  graceHours: number;
  minDaysBeforeStay: number;
};

function parseFiniteNumber(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function parseCampgroundBookingTerms(
  raw: unknown,
): CampgroundBookingTerms | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const paymentMode = parseParkPaymentMode(record.payment_mode);
  const planCode = parseOwnerPlanCode(record.plan_code);
  const commissionPercent = parseFiniteNumber(record.commission_percent);
  const minimumFee = parseFiniteNumber(record.minimum_fee);
  const graceHours = parseFiniteNumber(record.grace_hours);
  const minDays = parseFiniteNumber(record.min_days_before_stay);
  if (
    commissionPercent == null ||
    minimumFee == null ||
    graceHours == null ||
    minDays == null
  ) {
    return null;
  }
  return {
    paymentMode,
    planCode,
    currency: typeof record.currency === "string" ? record.currency : "CAD",
    commissionPercent,
    minimumFee,
    country: typeof record.country === "string" ? record.country : "CA",
    graceHours,
    minDaysBeforeStay: minDays,
  };
}

export function parseMoneyInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parsePercentInput(value: string): number | null {
  const n = parseMoneyInput(value);
  if (n == null || n > 100) return null;
  return n;
}

export function parseNonNegInt(value: string, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  if (!Number.isInteger(n) || n < 0 || n > max) return null;
  return n;
}
