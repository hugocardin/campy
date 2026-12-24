"use server";

import { ProfileUpdateInput } from "@/entities/profile_update_input";
import { redirect } from "@/i18n/navigation";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
} from "@/lib/errors";
import { isMissingProfilesColumn } from "@/lib/notification-preferences";
import {
  FULL_NAME_MAX_LENGTH,
  normalizePersonName,
} from "@/lib/profile-validation";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  normalizeStoredRigLengthFeet,
  parseStoredRigLengthUnit,
} from "@/lib/site-rig-length";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { getLocale } from "next-intl/server";

/**
 * Update the signed-in user's own profile (`full_name`, `default_rig_length`,
 * optional `preferred_rig_unit`, optional `email_booking_updates`, optional
 * `email_on_new_message`). Rig length is stored in feet; metres conversion
 * happens at the form edge. Preferred unit is `ft`/`m` when provided; omitted
 * → leave unchanged. Notification booleans write the columns directly.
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

    let emailOnNewMessage: boolean | undefined;
    if (
      "email_on_new_message" in input &&
      input.email_on_new_message !== undefined
    ) {
      if (typeof input.email_on_new_message !== "boolean") {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "email_on_new_message",
        });
      }
      emailOnNewMessage = input.email_on_new_message;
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

    // Column UPDATE allow-list includes email_booking_updates (B6 #100)
    // and email_on_new_message (#191). Do not set updated_at — trigger owns it.
    const updateRow: {
      full_name: string;
      default_rig_length: number | null;
      preferred_rig_unit?: "ft" | "m";
      email_booking_updates?: boolean;
      email_on_new_message?: boolean;
    } = {
      full_name: fullName,
      default_rig_length: defaultRigLength,
    };
    if (preferredRigUnit !== undefined) {
      updateRow.preferred_rig_unit = preferredRigUnit;
    }
    if (emailBookingUpdates !== undefined) {
      updateRow.email_booking_updates = emailBookingUpdates;
    }
    if (emailOnNewMessage !== undefined) {
      updateRow.email_on_new_message = emailOnNewMessage;
    }

    let updateResult = await supabase
      .from("profiles")
      .update(updateRow)
      .eq("id", user.id)
      .select("id")
      .single();

    // TODO: remove after 20261224060000_message_email_alerts is applied.
    // Default true can omit the missing column so other fields still save.
    // Turning alerts off must fail clearly until the column exists.
    if (
      updateResult.error &&
      isMissingProfilesColumn(updateResult.error, "email_on_new_message")
    ) {
      if (emailOnNewMessage === false) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "email_on_new_message",
          reason: "message_email_pref_unavailable",
        });
      }
      const { email_on_new_message: _unused, ...withoutPref } = updateRow;
      void _unused;
      updateResult = await supabase
        .from("profiles")
        .update(withoutPref)
        .eq("id", user.id)
        .select("id")
        .single();
    }

    if (updateResult.error) {
      return mapPostgrestError(updateResult.error);
    }
    if (updateResult.data == null) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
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
