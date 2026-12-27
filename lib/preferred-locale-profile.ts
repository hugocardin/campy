import "server-only";

import { cache } from "react";
import { isMissingProfilesColumn } from "@/lib/notification-preferences";
import {
  parsePreferredLocale,
  preferredLocaleSeedValue,
  type PreferredLocale,
} from "@/lib/preferred-locale";
import { createClient } from "@/lib/supabase/server";

export const readProfilePreferredLocale = cache(
  async (): Promise<PreferredLocale | undefined> => {
    try {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return undefined;
      const query = await supabase
        .from("profiles")
        .select("preferred_locale")
        .eq("id", user.id)
        .maybeSingle();
      if (query.error) {
        if (isMissingProfilesColumn(query.error, "preferred_locale")) {
          return undefined;
        }
        return undefined;
      }
      return (
        parsePreferredLocale(
          (query.data as { preferred_locale?: string | null } | null)
            ?.preferred_locale,
        ) ?? undefined
      );
    } catch {
      return undefined;
    }
  },
);

export async function seedPreferredLocaleIfUnset(
  locale: string,
): Promise<void> {
  const seed = preferredLocaleSeedValue(null, locale);
  if (!seed) return;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    await supabase
      .from("profiles")
      .update({ preferred_locale: seed })
      .eq("id", user.id)
      .is("preferred_locale", null);
  } catch {
    // Column missing until the coordinator applies the migration.
  }
}
