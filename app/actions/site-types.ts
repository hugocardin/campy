"use server";

import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
  SiteTypeMissingField,
} from "@/lib/errors";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  isProtectedSiteTypeCode,
  normalizeSiteTypeCode,
  SITE_TYPE_LABEL_MAX_LENGTH,
} from "@/lib/site-types/code";
import {
  handleDbSingle,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";

export interface SiteTypeCreateInput {
  code: string;
  label_en: string;
  label_fr: string;
  is_lodging?: boolean;
  requires_max_rig?: boolean;
  allows_driveway?: boolean;
  guest_filterable?: boolean;
}

export interface SiteTypeUpdateInput {
  id: string;
  label_en: string;
  label_fr: string;
  is_lodging: boolean;
  requires_max_rig: boolean;
  allows_driveway: boolean;
  guest_filterable: boolean;
}

function revalidateSiteTypeConsumers() {
  // Site type create/delete/update changes pickers and guest filters.
  revalidateLocalizedPath(routes.platformAdmin.root(), "layout");
  revalidateLocalizedPath(routes.home());
}

function normalizeLabel(
  input: unknown,
  field: string,
): ActionResult<string> {
  if (typeof input !== "string") {
    return resultError(CommonErrorCode.COMMON_MISSING_FIELD, { field });
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return resultError(CommonErrorCode.COMMON_MISSING_FIELD, { field });
  }
  if (trimmed.length > SITE_TYPE_LABEL_MAX_LENGTH) {
    return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG, { field });
  }
  return resultSuccess(trimmed);
}

function normalizeAttributes(input: {
  is_lodging?: boolean;
  requires_max_rig?: boolean;
  allows_driveway?: boolean;
  guest_filterable?: boolean;
}): {
  is_lodging: boolean;
  requires_max_rig: boolean;
  allows_driveway: boolean;
  guest_filterable: boolean;
} {
  const is_lodging = Boolean(input.is_lodging);
  // Lodging types never require max rig or allow driveway (DB CHECK).
  if (is_lodging) {
    return {
      is_lodging: true,
      requires_max_rig: false,
      allows_driveway: false,
      guest_filterable: Boolean(input.guest_filterable),
    };
  }
  return {
    is_lodging: false,
    requires_max_rig: Boolean(input.requires_max_rig),
    allows_driveway:
      input.allows_driveway === undefined ? true : Boolean(input.allows_driveway),
    guest_filterable: Boolean(input.guest_filterable),
  };
}

export async function createSiteTypeAction(
  input: SiteTypeCreateInput,
): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const normalized = normalizeSiteTypeCode(input.code);
    if (!normalized.ok) {
      if (normalized.reason === "too_long") {
        return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG, {
          field: SiteTypeMissingField.code,
        });
      }
      if (normalized.reason === "invalid_format") {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          reason: "invalid_format",
          field: SiteTypeMissingField.code,
        });
      }
      return resultError(CommonErrorCode.COMMON_MISSING_FIELD, {
        field: SiteTypeMissingField.code,
      });
    }

    const labelEn = normalizeLabel(input.label_en, SiteTypeMissingField.labelEn);
    if (!labelEn.success) return labelEn;
    const labelFr = normalizeLabel(input.label_fr, SiteTypeMissingField.labelFr);
    if (!labelFr.success) return labelFr;

    const attrs = normalizeAttributes(input);
    const supabase = await createClient();

    const result = await handleDbSingle(
      supabase
        .from("site_types")
        .insert({
          code: normalized.code,
          label_en: labelEn.data,
          label_fr: labelFr.data,
          ...attrs,
        })
        .select("*")
        .single(),
    );

    if (result.success) {
      revalidateSiteTypeConsumers();
    }

    return result;
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function updateSiteTypeAction(
  input: SiteTypeUpdateInput,
): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    if (!input.id) {
      return resultError(CommonErrorCode.COMMON_MISSING_FIELD, { field: "id" });
    }

    const labelEn = normalizeLabel(input.label_en, SiteTypeMissingField.labelEn);
    if (!labelEn.success) return labelEn;
    const labelFr = normalizeLabel(input.label_fr, SiteTypeMissingField.labelFr);
    if (!labelFr.success) return labelFr;

    const supabase = await createClient();

    const existing = await handleDbSingle(
      supabase
        .from("site_types")
        .select(
          "id, code, is_lodging, requires_max_rig, allows_driveway, guest_filterable",
        )
        .eq("id", input.id)
        .single(),
    );
    if (!existing.success) {
      return existing;
    }

    const attrs = normalizeAttributes(input);
    const protectedCode = isProtectedSiteTypeCode(existing.data.code);

    // Seeded codes: labels only. Reject (don't silently drop) attribute flips;
    // SQL protect_seeded_site_type_codes also blocks them.
    if (protectedCode) {
      if (
        attrs.is_lodging !== Boolean(existing.data.is_lodging) ||
        attrs.requires_max_rig !== Boolean(existing.data.requires_max_rig) ||
        attrs.allows_driveway !== Boolean(existing.data.allows_driveway) ||
        attrs.guest_filterable !== Boolean(existing.data.guest_filterable)
      ) {
        return resultError(DbErrorCode.DB_RESOURCE_IN_USE, {
          reason: "site_type_code_protected",
          field: SiteTypeMissingField.code,
        });
      }
    }

    const updatePayload = protectedCode
      ? {
          label_en: labelEn.data,
          label_fr: labelFr.data,
        }
      : {
          label_en: labelEn.data,
          label_fr: labelFr.data,
          ...attrs,
        };

    const { data, error } = await supabase
      .from("site_types")
      .update(updatePayload)
      .eq("id", input.id)
      .select("*")
      .single();

    if (error) {
      // Only map known trigger HINTs; other 23514s (label CHECKs, lodging attrs)
      // stay generic via mapPostgrestError (logs + errorId).
      if (error.code === "23514") {
        if (error.hint === "site_type_sites_incompatible") {
          return mapPostgrestError(error, {
            reason: "site_type_sites_incompatible",
          });
        }
        if (error.hint === "site_type_code_protected") {
          return mapPostgrestError(
            error,
            {
              reason: "site_type_code_protected",
              field: SiteTypeMissingField.code,
            },
            { errorCode: DbErrorCode.DB_RESOURCE_IN_USE },
          );
        }
      }
      return mapPostgrestError(error);
    }

    if (!data) {
      return resultError(DbErrorCode.DB_NOT_FOUND, { reason: "not_updated" });
    }

    revalidateSiteTypeConsumers();
    return resultSuccess(data);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function deleteSiteTypeAction(id: string): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    if (!id) {
      return resultError(CommonErrorCode.COMMON_MISSING_FIELD, { field: "id" });
    }

    const supabase = await createClient();

    const existing = await handleDbSingle(
      supabase.from("site_types").select("id, code").eq("id", id).single(),
    );
    if (!existing.success) {
      return existing;
    }
    if (isProtectedSiteTypeCode(existing.data.code)) {
      return resultError(DbErrorCode.DB_RESOURCE_IN_USE, {
        reason: "site_type_code_protected",
        field: SiteTypeMissingField.code,
      });
    }

    const { data, error } = await supabase
      .from("site_types")
      .delete()
      .eq("id", id)
      .select("id");

    if (error) {
      if (error.code === "23503") {
        return mapPostgrestError(
          error,
          { reason: "resource_in_use" },
          { errorCode: DbErrorCode.DB_RESOURCE_IN_USE },
        );
      }
      if (
        error.code === "23514" &&
        error.hint === "site_type_code_protected"
      ) {
        return mapPostgrestError(
          error,
          {
            reason: "site_type_code_protected",
            field: SiteTypeMissingField.code,
          },
          { errorCode: DbErrorCode.DB_RESOURCE_IN_USE },
        );
      }
      return mapPostgrestError(error);
    }

    if (!data || data.length === 0) {
      return resultError(DbErrorCode.DB_NOT_FOUND, {
        reason: "not_deleted",
      });
    }

    revalidateSiteTypeConsumers();
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
