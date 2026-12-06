"use server";

import { ProfileUpdateInput } from "@/entities/profile_update_input";
import { redirect } from "@/i18n/navigation";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
} from "@/lib/errors";
import {
  FULL_NAME_MAX_LENGTH,
  normalizePersonName,
} from "@/lib/profile-validation";
import { mergeEmailBookingUpdatesPref } from "@/lib/notification-preferences";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  normalizeStoredRigLengthFeet,
  parseStoredRigLengthUnit,
} from "@/lib/site-rig-length";
import {
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { getLocale } from "next-intl/server";

/**
 * Update the signed-in user's own profile (`full_name`, `default_rig_length`,
 * optional `preferred_rig_unit`, optional `email_booking_updates`). Rig length
 * is stored in feet; metres conversion happens at the form edge. Preferred
 * unit is `ft`/`m` when provided; omitted → leave unchanged. Notification
 * prefs merge into `notification_preferences` jsonb when provided (B6).
 * Email / role_id stay server-owned (RLS + BEFORE UPDATE trigger).
 * `updated_at` is set by `trg_profiles_set_updated_at` (not client-writable).
 */
export async function updateProfileAction(
  input: ProfileUpdateInput,
): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    // Server actions are public POSTs — validate runtime shape before methods.
    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "full_name",
      });
    }
    if (typeof input.full_name !== "string") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "full_name",
      });
    }
    if (
      !(
        input.default_rig_length === null ||
        typeof input.default_rig_length === "number"
      )
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "default_rig_length",
      });
    }

    let preferredRigUnit: "ft" | "m" | undefined;
    if (
      "preferred_rig_unit" in input &&
      input.preferred_rig_unit !== undefined
    ) {
      const parsed = parseStoredRigLengthUnit(input.preferred_rig_unit);
      if (!parsed) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "preferred_rig_unit",
        });
      }
      preferredRigUnit = parsed;
    }

    let emailBookingUpdates: boolean | undefined;
    if (
      "email_booking_updates" in input &&
      input.email_booking_updates !== undefined
    ) {
      if (typeof input.email_booking_updates !== "boolean") {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "email_booking_updates",
        });
      }
      emailBookingUpdates = input.email_booking_updates;
    }

    const fullName = normalizePersonName(input.full_name);
    if (!fullName) {
      return resultError(CommonErrorCode.COMMON_MISSING_FIELD, {
        field: "full_name",
      });
    }
    if (fullName.length > FULL_NAME_MAX_LENGTH) {
      return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG, {
        field: "full_name",
      });
    }

    let defaultRigLength: number | null = null;
    if (input.default_rig_length != null) {
      const parsed = normalizeStoredRigLengthFeet(input.default_rig_length);
      if (!parsed.ok) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "default_rig_length",
        });
      }
      defaultRigLength = parsed.feet;
    }

    // Column UPDATE grant is allow-listed (full_name, default_rig_length,
    // preferred_rig_unit, notification_preferences, …).
    // Do not set updated_at — trigger owns it.
    const updateRow: {
      full_name: string;
      default_rig_length: number | null;
      preferred_rig_unit?: "ft" | "m";
      notification_preferences?: Record<string, unknown>;
    } = {
      full_name: fullName,
      default_rig_length: defaultRigLength,
    };
    if (preferredRigUnit !== undefined) {
      updateRow.preferred_rig_unit = preferredRigUnit;
    }

    if (emailBookingUpdates !== undefined) {
      const current = await handleDbSingle(
        supabase
          .from("profiles")
          .select("notification_preferences")
          .eq("id", user.id)
          .single(),
      );
      if (!current.success) {
        return current;
      }
      updateRow.notification_preferences = mergeEmailBookingUpdatesPref(
        (current.data as { notification_preferences?: unknown })
          .notification_preferences,
        emailBookingUpdates,
      );
    }

    const result = await handleDbSingle(
      supabase
        .from("profiles")
        .update(updateRow)
        .eq("id", user.id)
        .select("id")
        .single(),
    );

    if (!result.success) {
      return result;
    }

    revalidateLocalizedPath(routes.profile());
    revalidateLocalizedPath(routes.profileEdit());
  } catch (err) {
    return handleUnexpectedError(err);
  }

  const locale = await getLocale();
  return redirect({
    href: routes.profile(),
    locale,
  });
}
