/**
 * Guest / park notification preferences.
 * `email_booking_updates` (B6) and `email_on_new_message` (#191) are booleans
 * that default true (opt-out).
 */

/** Missing / non-boolean → true (opt-out model). */
export function parseEmailBookingUpdates(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  return true;
}

/** Missing / non-boolean → true (opt-out model). */
export function parseEmailOnNewMessage(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  return true;
}

/** PostgREST error when a profiles column is not on the live schema yet. */
export function isMissingProfilesColumn(
  error: { code?: string; message?: string; details?: string | null },
  column: string,
): boolean {
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  return (
    text.toLowerCase().includes(column.toLowerCase()) &&
    (/could not find/i.test(text) ||
      /does not exist/i.test(text) ||
      error.code === "PGRST204")
  );
}
