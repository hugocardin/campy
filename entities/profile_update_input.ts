import type { RigLengthUnit } from "@/lib/site-rig-length";

/**
 * Guest-editable profile fields (own-row UPDATE allow-list).
 * `default_rig_length` is canonical feet; null clears the preference.
 * `preferred_rig_unit` is optional: omit / undefined → leave column unchanged
 * (older clients / untouched locale default); `ft`|`m` → persist.
 * `email_booking_updates` optional: omit → leave unchanged; boolean → set.
 * `email_on_new_message` optional: omit → leave unchanged; boolean → set.
 */
export type ProfileUpdateInput = {
  full_name: string;
  default_rig_length: number | null;
  preferred_rig_unit?: RigLengthUnit;
  email_booking_updates?: boolean;
  email_on_new_message?: boolean;
};
