/**
 * Shared client helpers for site / park availability UIs (D4 / E2).
 */

import {
  AVAILABILITY_PARSE_REASON_MESSAGE_KEY,
  SITE_AVAILABILITY_NOTE_MAX,
  type ParseSiteAvailabilityBlockReason,
} from "@/lib/site-availability-blocks";

export function parseIsoToUtcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

export function isAvailabilityParseReason(
  value: unknown,
): value is ParseSiteAvailabilityBlockReason {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(
      AVAILABILITY_PARSE_REASON_MESSAGE_KEY,
      value,
    )
  );
}

type AvailabilityMessageT = {
  (key: string, values?: Record<string, string | number | Date>): string;
};

export function availabilityParseMessage(
  reason: ParseSiteAvailabilityBlockReason,
  t: AvailabilityMessageT,
): string {
  const key = AVAILABILITY_PARSE_REASON_MESSAGE_KEY[reason];
  if (reason === "note_too_long") {
    return t(key, { max: SITE_AVAILABILITY_NOTE_MAX });
  }
  return t(key);
}
