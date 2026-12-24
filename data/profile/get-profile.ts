import { UserProfile } from "@/entities/user-profile";
import {
  ActionResult,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import {
  isMissingProfilesColumn,
  parseEmailBookingUpdates,
  parseEmailOnNewMessage,
} from "@/lib/notification-preferences";
import { parseStoredRigLengthUnit } from "@/lib/site-rig-length";
import { handleUnexpectedError, mapPostgrestError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

type ProfileWithRoleNameRow = {
  full_name: string | null;
  email: string | null;
  default_rig_length: number | string | null;
  preferred_rig_unit: string | null;
  email_booking_updates: boolean | null;
  email_on_new_message?: boolean | null;
  role_name: { code: string };
};

function toDefaultRigLength(
  value: number | string | null,
): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function toDomain(row: ProfileWithRoleNameRow, userId: string): UserProfile {
  return {
    id: userId,
    role_name: row.role_name.code,
    full_name: (row.full_name ?? "").trim(),
    email: (row.email ?? "").trim(),
    default_rig_length: toDefaultRigLength(row.default_rig_length),
    preferred_rig_unit: parseStoredRigLengthUnit(row.preferred_rig_unit),
    email_booking_updates: parseEmailBookingUpdates(row.email_booking_updates),
    email_on_new_message: parseEmailOnNewMessage(row.email_on_new_message),
  };
}

const PROFILE_SELECT_WITH_MESSAGE_PREF = `
        full_name, email, default_rig_length, preferred_rig_unit,
        email_booking_updates, email_on_new_message,
        role_name:user_roles ( code )
        `;

const PROFILE_SELECT_WITHOUT_MESSAGE_PREF = `
        full_name, email, default_rig_length, preferred_rig_unit,
        email_booking_updates,
        role_name:user_roles ( code )
        `;

export const getUserProfile = async (
  userId: string,
): Promise<ActionResult<UserProfile>> => {
  try {
    const supabase = await createClient();

    let query = await supabase
      .from("profiles")
      .select(PROFILE_SELECT_WITH_MESSAGE_PREF)
      .eq("id", userId)
      .single();

    // TODO: remove after 20261224060000_message_email_alerts is applied.
    if (
      query.error &&
      isMissingProfilesColumn(query.error, "email_on_new_message")
    ) {
      query = await supabase
        .from("profiles")
        .select(PROFILE_SELECT_WITHOUT_MESSAGE_PREF)
        .eq("id", userId)
        .single();
    }

    if (query.error) {
      return mapPostgrestError(query.error);
    }
    if (query.data == null) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    // @ts-expect-error — types are loose because of the join; improve later with generated types
    const userProfile = toDomain(query.data, userId);

    return resultSuccess(userProfile);
  } catch (err) {
    return handleUnexpectedError(err);
  }
};
