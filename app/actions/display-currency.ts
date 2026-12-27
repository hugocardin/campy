"use server";

import { cookies } from "next/headers";
import {
  DISPLAY_CURRENCY_COOKIE,
  parseDisplayCurrencyCookie,
} from "@/lib/currency-exchange";
import { parseGuestPriceCurrency } from "@/lib/campground-price";
import { isMissingProfilesColumn } from "@/lib/notification-preferences";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { createClient } from "@/lib/supabase/server";

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export async function setDisplayCurrencyAction(
  raw: string,
): Promise<{ ok: boolean }> {
  const currency = parseGuestPriceCurrency(raw);
  if (!currency) return { ok: false };

  const cookieStore = await cookies();
  cookieStore.set(DISPLAY_CURRENCY_COOKIE, currency, {
    path: "/",
    sameSite: "lax",
    maxAge: COOKIE_MAX_AGE,
  });

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      const { error } = await supabase
        .from("profiles")
        .update({ preferred_currency: currency })
        .eq("id", user.id);
      if (error && !isMissingProfilesColumn(error, "preferred_currency")) {
        console.error("[setDisplayCurrencyAction] profile update failed", {
          message: error.message,
        });
      }
    }
  } catch (error) {
    console.error("[setDisplayCurrencyAction] profile update threw", error);
  }

  revalidateLocalizedPath("/", "layout");
  return { ok: true };
}

export async function readDisplayCurrencyCookie(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return parseDisplayCurrencyCookie(
    cookieStore.get(DISPLAY_CURRENCY_COOKIE)?.value,
  );
}
