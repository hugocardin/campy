import { routes } from "@/lib/routes";

export const LEGAL_DOCUMENT_IDS = {
  terms: "terms",
  privacy: "privacy",
  /** Stable id so checkout / F4 can deep-link the cancellation policy. */
  cancellationPolicy: "cancellation-policy",
} as const;

export const CANCELLATION_POLICY_SECTION_IDS = {
  overview: "cancellation-policy-overview",
  pendingHolds: "cancellation-policy-pending-holds",
  confirmedBookings: "cancellation-policy-confirmed-bookings",
  refunds: "cancellation-policy-refunds",
} as const;

export const TERMS_SECTION_KEYS = [
  "usingCampy",
  "accounts",
  "bookings",
] as const;

export const PRIVACY_SECTION_KEYS = [
  "whatWeCollect",
  "howWeUse",
  "yourChoices",
] as const;

export const CANCELLATION_SECTION_KEYS = [
  "overview",
  "pendingHolds",
  "confirmedBookings",
  "refunds",
] as const;

export function cancellationPolicyHref(
  section?: keyof typeof CANCELLATION_POLICY_SECTION_IDS,
): string {
  const path = routes.cancellationPolicy();
  if (!section) return path;
  return `${path}#${CANCELLATION_POLICY_SECTION_IDS[section]}`;
}
