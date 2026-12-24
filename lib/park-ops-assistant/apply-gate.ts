/** Preview-to-apply gates for the owner assistant (#90 slice 2). */

export type BulkPreview = {
  ok?: boolean;
  conflicts?: unknown[];
  invalid?: unknown[];
};

export function csvMappingConfirmed(value: unknown): boolean {
  return value === true;
}

export function previewCanApply(preview: BulkPreview | null | undefined): boolean {
  if (!preview || preview.ok !== true) return false;
  if (Array.isArray(preview.conflicts) && preview.conflicts.length > 0) {
    return false;
  }
  if (Array.isArray(preview.invalid) && preview.invalid.length > 0) {
    return false;
  }
  return true;
}

export function applyWrote(result: unknown): boolean {
  return Boolean(
    result &&
      typeof result === "object" &&
      (result as { applied?: unknown }).applied === true,
  );
}

export function applyBlockedReason(
  preview: BulkPreview | null | undefined,
): "missing_preview" | "conflicts" | "invalid" | null {
  if (!preview) return "missing_preview";
  if (Array.isArray(preview.conflicts) && preview.conflicts.length > 0) {
    return "conflicts";
  }
  if (preview.ok !== true || (Array.isArray(preview.invalid) && preview.invalid.length > 0)) {
    return "invalid";
  }
  return null;
}
