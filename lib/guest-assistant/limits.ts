/** Chat limits for the guest booking assistant (#90 slice 3). */

export const GUEST_ASSISTANT_DAILY_CAP_DEFAULT = 30;
export const GUEST_ASSISTANT_DAILY_CAP_MAX = 500;

export const GUEST_ASSISTANT_MODEL_DEFAULT = "grok-4-1-fast-non-reasoning";

export const GUEST_ASSISTANT_MAX_MESSAGES = 40;
export const GUEST_ASSISTANT_MAX_USER_TEXT_CHARS = 8_000;
export const GUEST_ASSISTANT_MAX_USER_MESSAGE_CHARS = 16_000;
/** Search and site lists resend on the next chat turn. */
export const GUEST_ASSISTANT_MAX_ASSISTANT_MESSAGE_CHARS = 512 * 1024;
export const GUEST_ASSISTANT_MAX_HISTORY_CHARS = 1024 * 1024;

export const GUEST_ASSISTANT_SEARCH_LIMIT = 12;
export const GUEST_ASSISTANT_SITE_LIST_LIMIT = 40;

export function resolveGuestAssistantModel(raw: string | undefined): string {
  const model = raw?.trim();
  return model ? model : GUEST_ASSISTANT_MODEL_DEFAULT;
}

export function resolveGuestAssistantDailyCap(
  raw: string | undefined,
): number {
  if (raw == null || raw.trim() === "") {
    return GUEST_ASSISTANT_DAILY_CAP_DEFAULT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return GUEST_ASSISTANT_DAILY_CAP_DEFAULT;
  }
  return Math.min(parsed, GUEST_ASSISTANT_DAILY_CAP_MAX);
}

export function dailyCapReached(used: number, cap: number): boolean {
  return used >= cap;
}
