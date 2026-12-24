/** True when a parsed JSON value is a request object the assistant routes can read. */
export function isAssistantJsonObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
