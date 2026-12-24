/** True when a parsed JSON value is a request object the guest assistant route can read. */
export function isGuestAssistantJsonObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
