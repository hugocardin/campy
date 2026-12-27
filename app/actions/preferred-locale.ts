"use server";

import { cookies } from "next/headers";
import { isMissingProfilesColumn } from "@/lib/notification-preferences";
import {
  LOCALE_MANUAL_SWITCH_COOKIE,
  LOCALE_MANUAL_SWITCH_COOKIE_OPTIONS,
  NEXT_LOCALE_COOKIE,
  NEXT_LOCALE_COOKIE_OPTIONS,
  localeSwitchMayCommit,
  parsePreferredLocale,
} from "@/lib/preferred-locale";
import { createClient } from "@/lib/supabase/server";

export async function setPreferredLocaleAction(
  raw: string,
): Promise<{ ok: boolean }> {
  const locale = parsePreferredLocale(raw);
  if (!locale) return { ok: false };

  let signedIn = false;
  let saveFailed = false;
  let missingColumn = false;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      signedIn = true;
      const { error } = await supabase
        .from("profiles")
        .update({ preferred_locale: locale })
        .eq("id", user.id);
      if (error) {
        if (isMissingProfilesColumn(error, "preferred_locale")) {
          missingColumn = true;
        } else {
          console.error("[setPreferredLocaleAction] profile update failed", {
            message: error.message,
          });
          saveFailed = true;
        }
      }
    }
  } catch (error) {
    console.error("[setPreferredLocaleAction] profile update threw", error);
    return { ok: false };
  }

  if (
    !localeSwitchMayCommit({
      signedIn,
      saveFailed,
      missingColumn,
    })
  ) {
    return { ok: false };
  }

  const cookieStore = await cookies();
  cookieStore.set(NEXT_LOCALE_COOKIE, locale, NEXT_LOCALE_COOKIE_OPTIONS);
  cookieStore.set(
    LOCALE_MANUAL_SWITCH_COOKIE,
    "1",
    LOCALE_MANUAL_SWITCH_COOKIE_OPTIONS,
  );
  return { ok: true };
}
