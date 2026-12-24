/** CSV and chat limits for the owner/admin bulk-edit assistant (#90 slice 2). */

export const PARK_OPS_CSV_MAX_BYTES = 256 * 1024;
export const PARK_OPS_CSV_MAX_ROWS = 200;
export const PARK_OPS_CSV_MAX_COLUMNS = 32;
export const PARK_OPS_CSV_SAMPLE_ROWS = 5;

export const PARK_OPS_ASSISTANT_DAILY_CAP_DEFAULT = 100;
export const PARK_OPS_ASSISTANT_DAILY_CAP_MAX = 500;

export const PARK_OPS_ASSISTANT_MODEL_DEFAULT = "grok-4.7";

export const PARK_OPS_ASSISTANT_MAX_MESSAGES = 40;
export const PARK_OPS_ASSISTANT_MAX_MESSAGE_CHARS = 8_000;
export const PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS = 32_000;

export function resolveOwnerAssistantModel(
  raw: string | undefined,
): string {
  const model = raw?.trim();
  return model ? model : PARK_OPS_ASSISTANT_MODEL_DEFAULT;
}

export function resolveOwnerAssistantDailyCap(
  raw: string | undefined,
): number {
  if (raw == null || raw.trim() === "") {
    return PARK_OPS_ASSISTANT_DAILY_CAP_DEFAULT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return PARK_OPS_ASSISTANT_DAILY_CAP_DEFAULT;
  }
  return Math.min(parsed, PARK_OPS_ASSISTANT_DAILY_CAP_MAX);
}

export function dailyCapReached(used: number, cap: number): boolean {
  return used >= cap;
}
