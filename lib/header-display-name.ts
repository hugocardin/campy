/**
 * Short label for the top-bar account trigger: first word of the profile
 * name, then the email local-part. Empty when neither is available.
 */
export function headerDisplayName(
  fullName: string | null | undefined,
  email: string | null | undefined,
): string {
  const name = (fullName ?? "").trim();
  if (name) {
    return name.split(/\s+/)[0] ?? name;
  }
  const local = (email ?? "").trim().split("@")[0] ?? "";
  return local;
}
